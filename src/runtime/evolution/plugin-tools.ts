import { resolvePluginBindings } from './plugin-bindings.js';
import {
  defineContract,
  type PluginContract,
  type FileTreeArtifact,
  type JsonObject,
  type PluginRuntime,
  type EvolutionScope,
  type Binding,
  type FileTreeFile,
} from '../../contracts/index.js';
import { digest, object, string } from '../../shared/json.js';
import { parseConfig } from '../../shared/schema.js';
import type { PluginGrants } from './plugin-grants.js';
import type { PluginArtifact } from '../services/plugin-execution/build.js';
import { developmentTools, scaffold, textFile } from './plugin-scaffold.js';

export type PluginEnvironment = {
  grants: PluginGrants;
  runtime: PluginRuntime;
  scope: EvolutionScope;
  known: (id: string) => PluginContract | undefined;
  reservedIds?: string[];
};
type Options = PluginEnvironment & {
  id: string;
  bindings: Readonly<Record<string, Binding>>;
  contractFor?: (binding: string) => PluginContract;
};
export type PluginChange = {
  binding: string;
  plugin: string;
  config: JsonObject;
  action: 'add' | 'replace' | 'modify';
  artifact: PluginArtifact;
};
const manifest = 'plugins/changes.json';
function identifier(value: unknown): string {
  const id = string(value);
  if (
    !/^[a-zA-Z][a-zA-Z0-9._-]*$/.test(id) ||
    [
      'constructor',
      'prototype',
      'changes.json',
      'application',
      'reflection',
      'watchdog',
      'runtime',
    ].includes(id)
  )
    throw new Error('Reserved or invalid identifier ' + id);
  return id;
}
function sourceFiles(
  tree: FileTreeArtifact,
  plugin: string,
): Record<string, string> {
  const prefix = 'plugins/' + plugin + '/';
  return Object.fromEntries(
    tree.files
      .filter((f) => f.path.startsWith(prefix))
      .map((f) => [
        f.path.slice(prefix.length),
        new TextDecoder('utf-8', { fatal: true }).decode(
          Buffer.from(f.base64, 'base64'),
        ),
      ]),
  );
}
function summary(changes: PluginChange[]): JsonObject {
  return {
    changes: changes.map(({ artifact, ...change }) => ({
      ...change,
      digest: artifact.digest,
      contract: artifact.metadata.contract.id,
    })),
    require: Object.fromEntries(
      changes.map(({ binding, artifact }) => [
        binding,
        { contract: artifact.metadata.contract.id },
      ]),
    ),
  };
}
export class PluginDraft {
  readonly tools = developmentTools;
  private readonly sources = new Map<string, PluginContract>();
  private readonly artifacts = new Map<string, PluginArtifact>();
  private readonly manifests = new Map<string, PluginChange[]>();
  constructor(private readonly options: Options) {}
  private authorize(
    binding: string | undefined,
    contract: PluginContract,
  ): 'add' | 'replace' | 'modify' {
    const { scope, grants, bindings, known, contractFor } = this.options;
    if (binding && grants.immutable.includes(binding))
      throw new Error('Immutable binding ' + binding);
    const existing = known(contract.id);
    if (existing && digest(existing) !== digest(contract))
      throw new Error('Conflicting contract ' + contract.id);
    if (binding && Object.hasOwn(bindings, binding)) {
      if (!grants.edits.bindings?.[binding]?.includes('replace'))
        throw new Error('Replacement denied ' + binding);
      if (digest(contractFor?.(binding)) !== digest(contract))
        throw new Error('Incompatible replacement contract ' + binding);
      return 'replace';
    }
    const create = scope.plugins.create;
    if (
      !grants.edits.create ||
      !(existing
        ? create?.contracts?.includes(contract.id)
        : create?.allowNewContracts)
    )
      throw new Error('Creation denied ' + contract.id);
    return 'add';
  }
  private current(tree: FileTreeArtifact): PluginChange[] {
    const registration = tree.files.find((f) => f.path === manifest);
    if (!registration) return [];
    const changes = this.manifests.get(digest(registration));
    if (!changes) throw new Error('Unauthorized registration metadata');
    return changes;
  }
  graph(changes: PluginChange[], phase: 'draft' | 'final', used?: Set<string>) {
    const { contractFor, bindings, runtime } = this.options;
    const parent = contractFor
      ? Object.fromEntries(
          Object.keys(bindings).map((k) => [k, contractFor(k)]),
        )
      : {};
    return resolvePluginBindings(
      changes.map((c) => ({
        ...c,
        capabilities: c.artifact.metadata.capabilities!,
        contract: c.artifact.metadata.contract,
        grant: (c.action === 'add'
          ? runtime.added
          : runtime.bindings?.[c.binding]) ?? { services: [], invoke: [] },
      })),
      parent,
      phase,
      used,
    );
  }
  async capture(
    tree: FileTreeArtifact,
    signal: AbortSignal,
  ): Promise<PluginChange[]> {
    const { verifyPluginArtifact, pluginInputDigest } = await import(
      '../services/plugin-execution/build.js'
    );
    signal.throwIfAborted();
    const changes = this.current(tree);
    for (const file of tree.files) {
      if (
        file.path.startsWith('plugins/') &&
        file.path !== manifest &&
        !this.sources.has(file.path.split('/')[1]!)
      )
        throw new Error('Unauthorized plugin path ' + file.path);
    }
    for (const change of changes) {
      const { binding, plugin, artifact, config } = change;
      if (this.authorize(binding, artifact.metadata.contract) !== change.action)
        throw new Error('Plugin authorization changed');
      verifyPluginArtifact(artifact);
      if (
        pluginInputDigest({ files: sourceFiles(tree, plugin), config }) !==
        artifact.inputDigest
      )
        throw new Error('Stale plugin preview. Rebind ' + binding);
    }
    return changes;
  }
  async run(
    name: string,
    input: JsonObject,
    tree: FileTreeArtifact,
    signal: AbortSignal,
  ): Promise<{ result: JsonObject; edits?: FileTreeFile[] }> {
    signal.throwIfAborted();
    const { id: draftId, bindings, runtime, contractFor } = this.options;
    const changes = this.current(tree);
    const snapshot = digest(tree);
    const bindingNames = Object.keys(bindings);
    const view = { draftId, snapshot, bindingNames, ...summary(changes) };
    if (name === 'plugin_inspect' || name === 'plugin_diff')
      return {
        result: {
          ...view,
          workspaces: [...this.sources.keys()],
          definitions: bindingNames
            .filter(
              (k) =>
                !k.startsWith('_') &&
                !this.options.grants.immutable.includes(k),
            )
            .map((k) => ({
              binding: k,
              plugin: bindings[k]!.plugin,
              contract: object(contractFor?.(k) ?? {}),
            })),
        },
      };
    if (
      (name === 'plugin_scaffold' || name === 'plugin_bind') &&
      (input.draftId !== draftId || input.snapshot !== snapshot)
    )
      throw new Error('Stale plugin draft');
    const binding =
      input.binding === undefined ? undefined : identifier(input.binding);
    if (name === 'plugin_scaffold') {
      const plugin = identifier(input.id);
      if (
        this.options.reservedIds?.includes(plugin) ||
        Object.values(bindings).some((b) => b.plugin === plugin)
      )
        throw new Error('Reserved implementation identity ' + plugin);
      if (
        this.sources.has(plugin) ||
        Object.keys(sourceFiles(tree, plugin)).length
      )
        throw new Error('Workspace already exists');
      const contract =
        typeof input.contract === 'string'
          ? this.options.known(input.contract)
          : defineContract(input.contract);
      if (!contract) throw new Error('Unknown contract');
      this.authorize(binding, contract);
      this.sources.set(plugin, contract);
      return {
        result: { ...view, workspace: 'plugins/' + plugin },
        edits: scaffold(plugin, contract, !this.options.known(contract.id)),
      };
    }
    if (
      ![
        'plugin_bind',
        'plugin_build',
        'plugin_test',
        'plugin_validate',
      ].includes(name)
    )
      throw new Error('Unknown plugin tool');
    const plugin = identifier(input.plugin);
    const target = this.sources.get(plugin);
    if (!target) throw new Error('Unknown plugin workspace ' + plugin);
    const config = object(input.config ?? {});
    const action = this.authorize(binding, target);
    const pending = changes.filter((c) => c.binding !== binding);
    if (
      action === 'add' &&
      name === 'plugin_bind' &&
      pending.filter((c) => c.action === 'add').length >=
        runtime.maxAddedBindings
    )
      throw new Error('maxAddedBindings exceeded');
    const files = sourceFiles(tree, plugin);
    const { buildPlugin, pluginInputDigest } = await import(
      '../services/plugin-execution/build.js'
    );
    const key = pluginInputDigest({ files, config });
    let artifact = this.artifacts.get(key);
    if (!artifact) {
      artifact = await buildPlugin(
        {
          files,
          config,
          execution: runtime.execution,
          timeoutMs: runtime.workerTimeoutSeconds * 1000,
        },
        signal,
      );
      if (
        artifact.metadata.id !== plugin ||
        digest(artifact.metadata.contract) !== digest(target)
      )
        throw new Error('Plugin definition identity changed');
      this.artifacts.set(key, artifact);
    }
    const grant =
      action === 'add' ? runtime.added : runtime.bindings?.[binding!];
    for (const service of artifact.metadata.capabilities?.services ?? [])
      if (!grant?.services.includes(service))
        throw new Error('Denied capability ' + service);
    if (name !== 'plugin_bind')
      return {
        result: {
          ...view,
          valid: true,
          inputDigest: key,
          digest: artifact.digest,
        },
      };
    if (!binding) throw new Error('Missing binding');
    const normalized = parseConfig(artifact.metadata.configSchema, config);
    if (digest(normalized) !== digest(config))
      return this.run(name, { ...input, config: normalized }, tree, signal);
    const next = [
      ...pending,
      { binding, plugin, action, config, artifact },
    ].sort((a, b) => a.binding.localeCompare(b.binding));
    const result = {
      ...view,
      ...summary(next),
      dependencies: this.graph(next, 'draft'),
    };
    const file = textFile(
      manifest,
      JSON.stringify({ draftId, ...summary(next) }, null, 2) + '\n',
    );
    this.manifests.set(digest(file), next);
    return { result, edits: [file] };
  }
}
