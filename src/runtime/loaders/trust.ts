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

import { pathContains } from '../evolution/resources.js';
import { dependencies } from '../evolution/plugin-bindings.js';
import { lstat, readFile } from 'node:fs/promises';
import { configPathFields, isResourceUrl } from '../../shared/paths.js';
import { readArtifactFiles } from '../storage/index.js';
import type { RecipeDeclaration } from '../../contracts/recipe.js';
import type { Binding } from './binding.js';
import type { ReflectionConfig } from '../evolution/schema.js';
import { resolvePluginGrants } from '../evolution/plugin-grants.js';
import type { Registry } from '../registry/index.js';
import { digest, freezeSnapshot } from '../../shared/json.js';
import { validate } from '../../shared/schema.js';
import {
  processIsolation,
  requireIsolation,
} from '../services/plugin-execution/isolation.js';
export type TrustOptions = Pick<
  RecipeDeclaration,
  'pluginRuntime' | 'evaluationProtocol' | 'evolutionScope'
>;
type TrustInput = {
  options: TrustOptions;
  bindings: Readonly<Record<string, Binding>>;
  reflection?: ReflectionConfig;
  registry: Registry;
  memory?: string;
  graderResources?: string;
  packageInputs?: Record<string, { digest: string; added: boolean }>;
};
export type TrustLock = NonNullable<ReturnType<typeof resolveTrustLock>>;
export async function graderDigest(
  protocol: NonNullable<TrustOptions['evaluationProtocol']>,
  registry: Registry,
): Promise<string> {
  const { plugin, config } = protocol.evaluator;
  const definition = registry.get(plugin);
  const sources: Record<string, string> = {};
  const paths = [
    ...configPathFields(definition.configSchema, config),
    ...(definition.evaluationResources?.(config) ?? []),
  ];
  for (const { reference, pointer, kind } of paths) {
    if (isResourceUrl(reference))
      throw new Error('Official scoring resources require a locked local copy');
    const info = await lstat(reference);
    if (kind === 'directory' && info.isDirectory())
      sources[pointer] = digest({
        reference,
        files: await readArtifactFiles(reference),
      });
    else if (kind === 'file' && info.isFile())
      sources[pointer] = digest({
        reference,
        bytes: (await readFile(reference)).toString('base64'),
      });
    else throw new Error('Invalid official scoring resource ' + pointer);
  }
  return digest({
    sources,
    contract: definition.contract,
    implementation: registry.identity(plugin),
    config,
  });
}
export function resolveTrustLock({
  options,
  bindings,
  reflection,
  registry,
  memory,
  graderResources,
  packageInputs,
}: TrustInput) {
  const {
    pluginRuntime: runtime,
    evaluationProtocol: protocol,
    evolutionScope: scope,
  } = options;
  if (!runtime && !scope && !protocol && !reflection?.plugins) return;
  const isolation = runtime ? processIsolation() : undefined;
  if (runtime && isolation) requireIsolation(runtime.execution, isolation);
  const plugins = Object.fromEntries(
    Object.entries(bindings).map(([key, b]) => [key, b.pluginId]),
  );
  if (memory) plugins.memory = memory;
  const official = protocol?.evaluator.plugin;
  if (protocol) {
    const tasks = Object.values(protocol.splits).flat();
    if (new Set(tasks).size !== tasks.length)
      throw new Error('evaluationProtocol.splits must be disjoint');
    const [low, high] = protocol.scoring.range;
    if (low >= high)
      throw new Error('evaluationProtocol.scoring.range must increase');
    if (Object.values(plugins).includes(protocol.evaluator.plugin))
      throw new Error('Official evaluator cannot be a Policy binding');
    const evaluator = registry.get(protocol.evaluator.plugin);
    validate(
      evaluator.configSchema,
      protocol.evaluator.config,
      'evaluationProtocol.evaluator.config',
    );
  }
  const grants = resolvePluginGrants({
    plugins,
    immutableBindings: Object.entries(bindings)
      .filter(
        ([, binding]) =>
          binding.definition.contract.id === 'contract.gym' &&
          binding.config.mode === 'promote',
      )
      .map(([name]) => name),
    dependencies: Object.fromEntries(
      Object.entries(bindings).map(([name, b]) => [
        name,
        dependencies(b.toJSON().config, registry.get(b.pluginId).capabilities),
      ]),
    ),
    runtime,
    scope,
    reflection,
    official,
  });
  const paths = (name: string) => {
    const binding = bindings[name];
    return binding
      ? configPathFields(
          registry.get(binding.pluginId).configSchema,
          binding.toJSON().config,
        )
          .map((f) => f.reference)
          .filter((p) => !isResourceUrl(p))
      : [];
  };
  const protectedPaths = grants.immutable.flatMap(paths);
  if (protocol)
    protectedPaths.push(
      ...(
        registry
          .get(protocol.evaluator.plugin)
          .evaluationResources?.(protocol.evaluator.config) ?? []
      ).map((field) => field.reference),
    );
  if (protocol)
    protectedPaths.push(
      ...configPathFields(
        registry.get(protocol.evaluator.plugin).configSchema,
        protocol.evaluator.config,
      ).map((p) => p.reference),
    );
  for (const name of Object.keys(reflection?.targets ?? {})) {
    if (
      paths(name).some((path) =>
        protectedPaths.some(
          (p) => pathContains(p, path) || pathContains(path, p),
        ),
      )
    )
      throw new Error('Reflection target shares an immutable resource ' + name);
  }
  const state = {
    version: 1,
    ...(packageInputs ? { packageInputs } : {}),
    ...(Object.values(plugins).some((id) => id.startsWith('generated.'))
      ? {
          imported: Object.fromEntries(
            Object.entries(plugins)
              .filter(([, id]) => id.startsWith('generated.'))
              .map(([name, id]) => [name, registry.identity(id)]),
          ),
        }
      : {}),
    grants,
    identities: Object.fromEntries(
      grants.immutable.map((name) => [name, registry.identity(plugins[name])]),
    ),
    ...(isolation ? { isolation } : {}),
    ...(graderResources ? { graderResources } : {}),
    ...(official ? { evaluator: registry.identity(official) } : {}),
    optionsDigest: digest(options),
  };
  return freezeSnapshot({ ...state, digest: digest(state) });
}
