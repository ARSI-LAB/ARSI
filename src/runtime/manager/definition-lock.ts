// Copyright 2026 Huawei Technologies Co., Ltd.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { randomUUID } from 'node:crypto';
import {
  harnessCredentials,
  harnessEvaluator,
} from '../../plugins/shared/evaluator-adapter/harness-credentials.js';
import { lockCodexHome, validateHarnessInputs } from '../builtins.js';
import {
  harnessBinding,
  lockHarnessRuntime,
} from '../../plugins/shared/evaluator-adapter/harness-runtime.js';
import { lstat, readFile, mkdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type {
  ArtifactStore,
  JsonObject,
  JsonSchema,
} from '../../contracts/index.js';
import { object, string, digest } from '../../shared/json.js';
import { configPathFields, isResourceUrl } from '../../shared/paths.js';
import { pointerParent } from '../loaders/config.js';
import type { Recipe } from '../loaders/recipe.js';
import type { StrategySource } from '../loaders/strategy.js';
import type { Registry } from '../registry/index.js';
import { runtimeEvolutionKinds } from '../../contracts/runtime-evolution.js';
import { evolutionResourceSchemas } from '../evolution/schema.js';
import { evolutionAgentBinding } from '../evolution/validation.js';
import { inside } from '../storage/index.js';

export const definitionLockVersion = 'rsi.definition-lock/v4';

/** Resolve source content by its immutable experiment artifact, without evaluating it. */
export async function readLockedStrategy(
  locked: JsonObject,
  artifacts: ArtifactStore,
): Promise<StrategySource | undefined> {
  if (!locked.strategyOrigin) return;
  const origin = object(locked.strategyOrigin);
  const manifest = object(await artifacts.readJson(string(origin.manifestRef)));
  if (origin.revision !== manifest.revision)
    throw new Error('Locked Strategy revision mismatch');
  return { request: string(origin.request), manifest };
}

export function definitionArchiveId(id: string, locked: JsonObject): string {
  return digest({ id, definition: locked.digest });
}

export function readResourceOrigins(
  locked: JsonObject,
): Record<string, Record<string, string>> {
  return Object.fromEntries(
    Object.entries(object(locked.resourceOrigins)).map(([name, paths]) => [
      name,
      Object.fromEntries(
        Object.entries(object(paths)).map(([pointer, path]) => [
          pointer,
          string(path),
        ]),
      ),
    ]),
  );
}

function resourceSnapshots(
  locked: JsonObject,
): Map<string, { directory: string; artifactRef: string }> {
  if (!Array.isArray(locked.resources))
    throw new Error('Invalid locked resources');
  return new Map(
    locked.resources.map((raw) => {
      const resource = object(raw);
      const directory = string(resource.directory);
      return [
        basename(directory),
        { directory, artifactRef: string(resource.artifactRef) },
      ];
    }),
  );
}

/** Lock definitions and owned resource copies before the first business side effect. */
export async function lockDefinition(
  recipe: Recipe,
  registry: Registry,
  artifacts: ArtifactStore,
  directory: string,
  retry?: JsonObject,
  previous?: JsonObject,
  signal?: AbortSignal,
  installation?: JsonObject,
): Promise<JsonObject> {
  const declaration = recipe.toJSON();
  const evaluator = harnessEvaluator(declaration);
  const credentialVariables = evaluator
    ? [...harnessCredentials(evaluator.config)].sort()
    : [];
  const resources: JsonObject[] = [];
  const plugins: JsonObject = {};
  const bindingVersions: JsonObject = {};
  const resourceOrigins: JsonObject = {};
  const previousResources = previous && resourceSnapshots(previous);
  // Publish paths only through the definition lock. A dead writer can leave
  // an incomplete copy, which no later initialization may reuse or overwrite.
  const attemptDirectory = retry
    ? inside(directory, join(directory, string(retry.ref)))
    : join(directory, 'initial-' + randomUUID());
  const application = object(declaration.application);
  if (application.plugin === 'application.harness')
    await validateHarnessInputs(
      object(application.config),
      harnessBinding(declaration)?.name,
      signal,
    );
  const runtimeLock = await lockHarnessRuntime(
    declaration,
    attemptDirectory,
    previous,
    signal,
    dirname(recipe.sourcePath),
    recipe.requestedRuntime,
  );
  const capture = async (
    id: string,
    config: JsonObject,
    owner: string,
    schema?: JsonSchema,
    prefix = '',
  ): Promise<JsonObject> => {
    if (id) plugins[id] = registry.identity(id);
    const sourceConfig = structuredClone(config);
    const localResources: JsonObject = {};
    for (const field of configPathFields(
      schema ?? registry.get(id).configSchema,
      config,
    )) {
      const pointer = prefix + field.pointer;
      const { parent, key } = pointerParent(config, field.pointer);
      const source = string(
        Array.isArray(parent) ? parent[Number(key)] : parent[key],
      );
      const origins = object(resourceOrigins[owner] ?? {});
      origins[pointer] = source;
      resourceOrigins[owner] = origins;
      if (isResourceUrl(source)) continue;
      const info = await lstat(source);
      if (
        info.isSymbolicLink() ||
        (field.kind === 'file' ? !info.isFile() : !info.isDirectory())
      )
        throw new Error(`Invalid locked resource ${owner}${pointer}`);
      const slot = digest({ owner, pointer }).slice(0, 32);
      const artifactRef =
        field.kind === 'directory'
          ? await artifacts.capture(source)
          : await artifacts.putJson({
              kind: 'file-tree',
              files: [
                {
                  path: basename(source),
                  mode: info.mode & 0o777,
                  base64: (await readFile(source)).toString('base64'),
                },
              ],
            });
      const saved = previousResources?.get(slot);
      const target =
        saved?.artifactRef === artifactRef
          ? inside(directory, saved.directory)
          : join(attemptDirectory, slot);
      await restoreResource(artifacts, target, artifactRef);
      resources.push({ directory: target, artifactRef });
      localResources[pointer] = artifactRef;
      const lockedPath =
        field.kind === 'directory' ? target : join(target, basename(source));
      if (Array.isArray(parent)) parent[Number(key)] = lockedPath;
      else parent[key] = lockedPath;
    }
    if (id)
      bindingVersions[owner] = digest({ id, sourceConfig, localResources });
    return localResources;
  };
  await capture(
    '',
    object(object(declaration.policy).config),
    '_policy',
    recipe.policy.configSchema,
  );
  await capture(
    string(application.plugin),
    object(application.config),
    '_application',
  );
  for (const [name, entry] of Object.entries(object(declaration.bindings))) {
    const binding = object(entry);
    await capture(string(binding.plugin), object(binding.config), name);
  }
  const evolution: JsonObject = {};
  const synthesized = recipe.bindings[evolutionAgentBinding];
  if (synthesized) {
    const id = synthesized.pluginId;
    await capture(
      id,
      structuredClone(synthesized.config),
      evolutionAgentBinding,
    );
    if (previous && object(previous.plugins)[id] !== plugins[id])
      throw new Error(
        'Locked runtime evolution Agent implementation changed: ' + id,
      );
  }
  for (const kind of runtimeEvolutionKinds) {
    const module = recipe[kind];
    if (!module) {
      evolution[kind] = null;
      continue;
    }
    const owner = '_' + kind;
    const data = object(structuredClone(module));
    if (previous && previous[kind]) {
      const old = object(previous[kind]);
      const pluginId = string(old.plugin);
      if (object(previous.plugins)[pluginId] !== registry.identity(pluginId))
        throw new Error(
          'Locked runtime evolution implementation changed: ' + pluginId,
        );
      plugins[pluginId] = registry.identity(pluginId);
      bindingVersions[owner] = object(previous.bindingVersions)[owner]!;
      const origins = object(object(previous.resourceOrigins)[owner] ?? {});
      resourceOrigins[owner] = origins;
      for (const pointer of Object.keys(origins)) {
        const saved = previousResources?.get(
          digest({ owner, pointer }).slice(0, 32),
        );
        if (!saved) continue;
        await restoreResource(
          artifacts,
          inside(directory, saved.directory),
          saved.artifactRef,
        );
        resources.push(saved);
      }
      evolution[kind] = old;
      continue;
    }
    await capture(
      module.plugin,
      object(data.config),
      owner,
      undefined,
      '/config',
    );
    if (
      kind === 'reflection' &&
      recipe.policy.isTypescript &&
      recipe.reflection?.strategy?.policy
    ) {
      data.policyGuide = await readFile(
        new URL(
          '../../../skills/arsi/references/typescript-policy.md',
          import.meta.url,
        ),
        'utf8',
      );
    }
    const schema = evolutionResourceSchemas[kind];
    const fields = schema ? await capture('', data, owner, schema) : {};
    data.digest = digest({
      configuration: module.digest,
      ...(data.policyGuide ? { policyGuide: data.policyGuide } : {}),
      pluginResources: bindingVersions[owner],
      fields,
    });
    evolution[kind] = data;
  }
  const locked: JsonObject = {
    schemaVersion: definitionLockVersion,
    ...(credentialVariables.length ? { credentialVariables } : {}),
    policyApplicationConfig: true,
    ...lockCodexHome(plugins, previous),
    ...(recipe.trust ? { trust: recipe.trust } : {}),
    recipe: declaration,
    policy: recipe.policy.toJSON(),
    ...(recipe.strategySource
      ? {
          strategyOrigin: {
            revision: recipe.strategySource.manifest.revision!,
            request: recipe.strategySource.request,
            manifestRef: await artifacts.putJson(
              recipe.strategySource.manifest,
            ),
          },
        }
      : {}),
    recipeSourcePath: recipe.sourcePath,
    policySourcePath: recipe.policy.sourcePath,
    plugins,
    pluginDescriptions: Object.fromEntries(
      Object.keys(plugins).flatMap((id) => {
        const description = registry.get(id).description;
        return description?.trim() ? [[id, description]] : [];
      }),
    ),
    bindingVersions,
    resources,
    ...(runtimeLock ? { runtimeLock } : {}),
    ...(installation ? { installation } : {}),
    resourceOrigins,
    ...evolution,
    ...(retry === undefined ? {} : { retry }),
  };
  return { ...locked, digest: digest(locked) };
}

// Auto-discovery is a one-time import. Only the locked copy can supply a retry.
export async function restoreInstallation(
  locked: JsonObject,
  artifacts: ArtifactStore,
  directory: string,
) {
  if (!locked.installation || !object(locked.installation).resources) return;
  const app = object(object(object(locked.recipe).application).config);
  const path = object(app.baseline ?? {}).directory;
  if (!path) return;
  const snapshot = resourceSnapshots(locked).get(basename(string(path)));
  if (!snapshot || snapshot.directory !== path)
    throw new Error('Missing locked installation snapshot');
  await restoreResource(
    artifacts,
    inside(directory, snapshot.directory),
    snapshot.artifactRef,
  );
}

async function restoreResource(
  artifacts: ArtifactStore,
  target: string,
  ref: string,
): Promise<void> {
  try {
    await lstat(target);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
      throw error;
    await mkdir(dirname(target), { recursive: true });
    await artifacts.materialize(ref, target);
    return;
  }
  if ((await artifacts.capture(target)) !== ref)
    throw new Error(`Locked resource contents differ: ${target}`);
}

export function assertDefinitionLock(locked: JsonObject): void {
  if (locked.schemaVersion !== definitionLockVersion)
    throw new Error(
      `Unsupported experiment definition lock ${String(locked.schemaVersion)}. Resuming requires ${definitionLockVersion}. Start a new experiment.`,
    );
  assertDefinitionDigest(locked);
}

export function assertDefinitionDigest(locked: JsonObject): void {
  const { digest: expected, ...content } = locked;
  if (expected !== digest(content))
    throw new Error('Experiment definition lock digest mismatch');
}
