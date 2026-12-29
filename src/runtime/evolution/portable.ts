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

import {
  portablePlugin,
  writePluginPackage,
  strategyCodeFormat,
} from './portable-plugin.js';
import { parseArtifact } from '../services/plugin-execution/artifact.js';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { resolve, join, dirname, win32 } from 'node:path';
import {
  parseFileTree,
  type ArtifactStore,
  type FactStore,
  type JsonObject,
  type JsonValue,
} from '../../contracts/index.js';
import { digest, object, string, strings } from '../../shared/json.js';
import { payloadSecrets, secretValues } from '../../shared/secrets.js';
import { parseCoveringRoots, memberPath } from './resources.js';
import { parameterPath } from './parameters.js';
import { portableAnalysisBody } from './training-analysis.js';

export const strategyFormat = 'rsi.strategy/v1';

/** Registered interfaces stay fixed. Local defaults and application settings come from the destination. */
export function policyInterface(policy: JsonObject): string {
  const {
    id,
    require: requirements,
    config_schema,
    input_schema,
    output_schema,
    input,
    partial_output,
  } = policy;
  return digest({
    id,
    requirements,
    config_schema,
    input_schema,
    output_schema,
    input,
    partial_output: partial_output ?? null,
  });
}

export function portableText(text: string, secrets: string[]): void {
  if (
    secrets.some((s) => text.includes(s)) ||
    /\b(?:api[-_]?key|access[-_]?token|password|client[-_]?secret|authorization)["']?\s*[:=]\s*["']?(?:bearer\s+)?[\w+./=-]{8,}/i.test(
      text,
    ) ||
    /\b(?:artifact:|(?:candidate|measurement|memory)-)[0-9a-f]{32,}\b/i.test(
      text,
    ) ||
    /(?:^|[\s"'=])(?:\/(?:home|Users|tmp|mnt|var|opt|root|private)\/|[a-z]:[\\/])/im.test(
      text,
    )
  )
    throw new Error(
      'Strategy contains a machine path, credential or experiment-local reference',
    );
}

export function portableValue(value: JsonValue, secrets: string[]): void {
  if (typeof value === 'string') {
    if (win32.isAbsolute(value))
      throw new Error('Strategy contains an absolute path');
    portableText(value, secrets);
  } else if (value && typeof value === 'object')
    for (const item of Object.values(value)) portableValue(item, secrets);
}

/** Extract only active, version-owned settings. No attempt, activation, live State or source paths. */
export async function portableRevision(
  facts: FactStore,
  artifactsFor: (id: string) => ArtifactStore,
  ref: string,
): Promise<JsonObject> {
  // Loading Recipe schemas must not initialize the Manager's built-in plugins.
  const { assertDefinitionLock } = await import(
    '../manager/definition-lock.js'
  );
  const revision = await facts.read('revisions', ref);
  const id = string(revision.experimentId);
  const lock = await facts.read('definitions', id);
  assertDefinitionLock(lock);
  const activation = await facts.read('activations', id);
  let head = activation.reflectionRevisionRef;
  const seen = new Set<string>();
  while (typeof head === 'string' && head !== ref) {
    if (seen.has(head)) throw new Error('Invalid revision ancestry');
    seen.add(head);
    const entry = await facts.read('revisions', head);
    if (entry.experimentId !== id || entry.ref !== head)
      throw new Error('Revision owner mismatch');
    head = entry.parentRef;
  }
  if (ref !== revision.ref || head !== ref)
    throw new Error('Only committed revisions can initialize a strategy');
  const policy = object(lock.policy);
  const strategy = object(
    revision.strategy,
    'Revision has no reusable strategy',
  );
  const bindings: JsonObject = {};
  const targets = object(revision.targetRules ?? {});
  const files = parseFileTree(
    await artifactsFor(id).readJson(string(revision.resourceRef)),
  ).files;
  const secrets = payloadSecrets(
    strategy.body,
    payloadSecrets(lock, secretValues()),
  );
  const retained = object(object(revision.transition ?? {}).plugins ?? {});
  const body = portableAnalysisBody(
    object(strategy.body),
    object(policy.require ?? {}),
    retained,
  );
  portableValue(body, secrets);
  const resources = files.filter(
    (f) => f.path !== 'manifest.json' && !f.path.startsWith('parameters/'),
  );
  for (const file of resources)
    portableText(
      new TextDecoder('utf-8', { fatal: true }).decode(
        Buffer.from(file.base64, 'base64'),
      ),
      secrets,
    );
  for (const [name, raw] of Object.entries(
    object(object(lock.recipe).bindings),
  )) {
    const plugin = string(object(raw).plugin);
    const rule = object(targets[name] ?? {});
    const paths = [
      ...Object.keys(object(rule.parameters ?? {})),
      ...strings(rule.config ?? []),
    ];
    const values: JsonObject = {};
    if (paths.length) {
      const file = files.find((f) => f.path === parameterPath(name));
      if (!file) throw new Error('Missing configuration snapshot for ' + name);
      const config = object(
        JSON.parse(Buffer.from(file.base64, 'base64').toString('utf8')),
      );
      for (const pointer of paths)
        if (Object.hasOwn(config, pointer)) values[pointer] = config[pointer]!;
      portableValue(values, secrets);
    }
    bindings[name] = {
      plugin,
      identity: string(object(lock.plugins)[plugin]),
      paths,
      values,
      resources: {},
    };
  }
  for (const root of parseCoveringRoots(revision.sourceRoots))
    for (const member of root.members)
      object(object(bindings[member.binding]).resources)[member.pointer] = {
        kind: member.kind,
        path: memberPath(root, member),
      };
  const plugins: JsonObject = {},
    packages: JsonObject = {};
  for (const [name, value] of Object.entries(retained)) {
    const entry = object(value);
    const artifact = parseArtifact(
      await artifactsFor(id).readJson(string(entry.ref)),
    );
    if (
      entry.digest !== artifact.digest ||
      entry.plugin !== artifact.metadata.id ||
      digest(entry.contract) !== digest(artifact.metadata.contract)
    )
      throw new Error('Invalid exported plugin identity');
    const payload = portablePlugin(artifact, secrets);
    const key = digest(payload);
    const config = object(entry.config);
    portableValue(config, secrets);
    packages[key] = payload;
    plugins[name] = {
      package: key,
      contract: object(artifact.metadata.contract),
      config,
    };
  }
  const code = Object.keys(plugins).length > 0;
  return {
    ...(code ? { plugins, packages } : {}),
    schemaVersion: code ? strategyCodeFormat : strategyFormat,
    revision: ref,
    policyId: string(policy.id),
    interface: policyInterface(policy),
    body,
    triggers: object(strategy.triggers),
    bindings,
    tree: { kind: 'file-tree', files: resources },
  };
}

export async function exportStrategy(
  manifest: JsonObject,
  to: string,
): Promise<JsonObject> {
  const directory = resolve(to);
  await mkdir(dirname(directory), { recursive: true });
  await mkdir(directory);
  try {
    const packages = object(manifest.packages ?? {});
    for (const [hash, value] of Object.entries(packages)) {
      if (digest(value) !== hash) throw new Error('Package identity changed');
      await writePluginPackage(join(directory, 'plugins', hash), object(value));
    }
    manifest = { ...manifest };
    delete manifest.packages;
    await writeFile(
      join(directory, 'strategy.json'),
      JSON.stringify({ manifest, digest: digest(manifest) }, null, 2) + '\n',
      { flag: 'wx' },
    );
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  return {
    directory,
    revision: manifest.revision!,
    policyId: manifest.policyId!,
    digest: digest(manifest),
  };
}
