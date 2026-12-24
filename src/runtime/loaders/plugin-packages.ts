import { resolve } from 'node:path';
import type {
  JsonObject,
  PluginGrant,
  PluginRuntime,
  EvaluationProtocol,
  PluginContract,
} from '../../contracts/index.js';
import { digest, object, string, unknownKeys } from '../../shared/json.js';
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
/** Read all declarations and check the destination graph before any disposable worker starts. */
export async function loadPackages(
  provided: JsonObject,
  manifest: JsonObject | undefined,
  policy: Policy,
  base: Policy,
  directory: string,
  registry: Registry,
  runtime?: PluginRuntime,
  protocol?: EvaluationProtocol,
): Promise<Registry | undefined> {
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
        runtime,
        item.grant,
        protocol,
      );
      provided[name] = { plugin: id, config: item.config };
    }
    return local;
  } catch (error) {
    await local.dispose();
    throw error;
  }
}
