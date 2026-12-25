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

import { resolve } from 'node:path';
import type {
  JsonObject,
  PluginGrant,
  PluginRuntime,
  EvaluationProtocol,
  EvolutionScope,
  PluginContract,
} from '../../contracts/index.js';
import {
  digest,
  object,
  string,
  strings,
  unknownKeys,
} from '../../shared/json.js';
import { validate } from '../../shared/schema.js';
import {
  authorizePackage,
  readPluginPackage,
  rebuildPlugin,
} from '../evolution/portable-plugin.js';
import { registerArtifact } from '../evolution/plugin-revision.js';
import {
  resolvePluginBindings,
  consumers,
} from '../evolution/plugin-bindings.js';
import type { Policy } from '../policy/policy.js';
import type { Registry } from '../registry/index.js';

type Incoming = {
  payload: JsonObject;
  config: JsonObject;
  grant: PluginGrant;
  contract: PluginContract;
  added: boolean;
};
/** Read all declarations and check the destination graph before importing any dynamic plugin code. */
export async function loadPackages(
  provided: JsonObject,
  manifest: JsonObject | undefined,
  policy: Policy,
  base: Policy,
  directory: string,
  registry: Registry,
  runtime?: PluginRuntime,
  protocol?: EvaluationProtocol,
  scope?: EvolutionScope,
  lockedTrust?: JsonObject,
): Promise<
  | {
      registry: Registry;
      inputs: Record<string, { digest: string; added: boolean }>;
    }
  | undefined
> {
  const packages = object(manifest?.packages ?? {});
  const references = object(manifest?.plugins ?? {});
  const aliases = new Set([
    ...Object.keys(references),
    ...Object.keys(provided).filter(
      (k) => object(provided[k]).package !== undefined,
    ),
  ]);
  if (!aliases.size) return;
  if (!runtime) throw new Error('pluginRuntime is required for imported code');
  const incoming = new Map<string, Incoming>();
  const inputs: Record<string, { digest: string; added: boolean }> = {};
  const { pluginInputDigest } = await import(
    '../services/plugin-execution/build.js'
  );
  for (const name of aliases) {
    const original = object(provided[name] ?? {});
    const reference =
      references[name] === undefined ? undefined : object(references[name]);
    if (
      !/^[a-zA-Z][\w.-]*$/.test(name) ||
      !Object.hasOwn(policy.requirements, name) ||
      [
        'application',
        'reflection',
        'watchdog',
        'runtime',
        'constructor',
        'prototype',
      ].includes(name)
    )
      throw new Error('Unknown package binding ' + name);
    const added = !Object.hasOwn(base.requirements, name);
    const immutable = scope?.plugins.immutable;
    const originalDefinition = object(
      object(base.defaults.bindings ?? {})[name] ?? {},
    ).plugin;
    if (
      immutable?.bindings?.includes(name) ||
      (typeof originalDefinition === 'string' &&
        immutable?.implementations?.includes(originalDefinition))
    )
      throw new Error('Cannot override immutable binding ' + name);
    if (!reference && added)
      throw new Error('Standalone plugins cannot inject Policy steps');
    if (reference && original.package !== undefined)
      throw new Error('Duplicate package selection ' + name);
    const grant =
      runtime.bindings?.[name] ?? (added ? runtime.added : undefined);
    if (!grant) throw new Error('Missing destination grant for ' + name);
    if (reference)
      unknownKeys(
        reference,
        ['package', 'contract', 'config'],
        'portable binding',
      );
    const payload = reference
      ? object(packages[string(reference.package)])
      : await readPluginPackage(resolve(directory, string(original.package)));
    if (reference && digest(payload) !== reference.package)
      throw new Error('Plugin reference digest mismatch');
    const config = structuredClone(
      object(reference?.config ?? original.config ?? {}),
    );
    const meta = authorizePackage(payload, { runtime, grant, config });
    if (
      meta.contract.id === 'contract.agent' ||
      meta.id === protocol?.evaluator.plugin
    )
      throw new Error(
        'Imported code cannot replace the trusted control Agent or official evaluator',
      );
    if (immutable?.implementations?.includes(meta.id))
      throw new Error('Cannot import immutable implementation ' + meta.id);
    const buildDigest = pluginInputDigest({
      files: Object.fromEntries(
        Object.entries(object(payload.files)).map(([key, body]) => [
          key,
          string(body),
        ]),
      ),
      entry: string(payload.entry),
      npm: runtime.npm,
      config,
      resources: strings(object(payload.dependencies).resources),
    });
    inputs[name] = { digest: digest({ payload, buildDigest, config }), added };
    const contract = policy.requirements[name]!;
    if (digest(meta.contract) !== digest(contract))
      throw new Error('Incompatible imported plugin contract ' + name);
    validate(meta.configSchema, config, 'Package config ' + name);
    incoming.set(name, { payload, grant, config, contract, added });
  }
  if (
    [...incoming.values()].filter((item) => item.added).length >
    runtime.maxAddedBindings
  )
    throw new Error('Imported code exceeds maxAddedBindings');
  if (
    lockedTrust &&
    digest(lockedTrust.packageInputs ?? null) !== digest(inputs)
  )
    throw new Error(
      'Retry cannot change a locked plugin package or its build inputs',
    );
  const nodes = [...incoming.entries()].map(([binding, item]) => {
    const meta = authorizePackage(item.payload, { runtime, grant: item.grant });
    return {
      binding,
      plugin: meta.id,
      contract: item.contract,
      action: item.added ? ('add' as const) : ('replace' as const),
      config: item.config,
      capabilities: meta.capabilities!,
      grant: item.grant,
    };
  });
  resolvePluginBindings(
    nodes,
    base.requirements,
    'final',
    consumers(policy.toJSON()),
  );
  const local = registry.experimentView();
  try {
    for (const [name, item] of incoming) {
      const artifact = await rebuildPlugin(item.payload, {
        runtime,
        grant: item.grant,
        config: item.config,
      });
      const id =
        'generated.' + digest({ binding: name, digest: artifact.digest });
      registerArtifact(
        local,
        id,
        name,
        artifact,
        item.config,
        runtime,
        item.grant,
        protocol,
      );
      provided[name] = { plugin: id, config: item.config };
    }
    return { registry: local, inputs };
  } catch (error) {
    await local.dispose();
    throw error;
  }
}
