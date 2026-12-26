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
import { resolvePluginBindings } from './plugin-bindings.js';
import {
  defineContract,
  type PluginContract,
  type FileTreeArtifact,
  type JsonObject,
  type PluginRuntime,
  type EvolutionScope,
  type Binding,
  type FactStore,
  type ArtifactStore,
  type FileTreeFile,
} from '../../contracts/index.js';
import type { PluginSourceSnapshot } from '../loaders/plugin-sources.js';
import { parseArtifact } from '../services/plugin-execution/artifact.js';
import { digest, object, string, strings } from '../../shared/json.js';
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
  source?: (id: string) => Promise<PluginSourceSnapshot>;
};
type Options = PluginEnvironment & {
  id: string;
  journal?: {
    facts: FactStore;
    artifacts: ArtifactStore;
    experimentId: string;
  };
  parentPlugins?: JsonObject;
  readSource?: (ref: string) => Promise<unknown>;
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
  private readonly copies = new Map<
    string,
    { binding: string; snapshot: PluginSourceSnapshot }
  >();
  private readonly sources = new Map<string, PluginContract>();
  private readonly artifacts = new Map<string, PluginArtifact>();
  private readonly manifests = new Map<string, PluginChange[]>();
  constructor(private readonly options: Options) {}
  private remainingSlots(changes: PluginChange[]): number {
    const added = new Set(
      Object.entries(this.options.parentPlugins ?? {})
        .filter(([, row]) => object(row).action === 'add')
        .map(([name]) => name),
    );
    for (const { binding, action } of changes)
      if (action === 'add') added.add(binding);
    return Math.max(0, this.options.runtime.maxAddedBindings - added.size);
  }

  permissions(tree?: FileTreeArtifact): JsonObject {
    const { runtime, scope, grants } = this.options;
    const create = grants.edits.create ? (scope.plugins.create ?? null) : null;
    const remainingSlots = create
      ? this.remainingSlots(tree ? this.current(tree) : [])
      : 0;
    const empty = { services: [], invoke: [] };
    return structuredClone({
      create,
      canAddBinding:
        remainingSlots > 0 &&
        !!(create?.allowNewContracts || create?.contracts?.length),
      remainingSlots,
      added: create ? (runtime.added ?? empty) : null,
      bindings: Object.fromEntries(
        Object.entries(grants.edits.bindings ?? {}).map(([alias, modes]) => [
          alias,
          { modes, grant: runtime.bindings?.[alias] ?? empty },
        ]),
      ),
      immutableBindings: grants.immutable,
      maxAddedBindings: runtime.maxAddedBindings,
      npm: runtime.npm ?? {},
    });
  }

  private authorize(
    binding: string | undefined,
    contract: PluginContract,
    modify = false,
  ): 'add' | 'replace' | 'modify' {
    const { scope, grants, bindings, known, contractFor } = this.options;
    if (binding && grants.immutable.includes(binding))
      throw new Error('Immutable binding ' + binding);
    const existing = known(contract.id);
    if (existing && digest(existing) !== digest(contract))
      throw new Error('Conflicting contract ' + contract.id);
    if (binding && Object.hasOwn(bindings, binding)) {
      const mode = modify ? 'modify' : 'replace';
      if (!grants.edits.bindings?.[binding]?.includes(mode))
        throw new Error(
          (modify ? 'Modification denied ' : 'Replacement denied ') + binding,
        );
      if (digest(contractFor?.(binding)) !== digest(contract))
        throw new Error('Incompatible replacement contract ' + binding);
      return mode;
    }
    if (modify) throw new Error('Modification requires an existing binding');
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
  private parent(binding: string): JsonObject | undefined {
    const parent = this.options.parentPlugins?.[binding];
    return parent ? object(parent) : undefined;
  }
  private async copy(
    binding: string,
    plugin: string,
    helpers: string[],
  ): Promise<PluginSourceSnapshot> {
    const { privateSource } = await import('../loaders/plugin-sources.js');
    const parent = this.parent(binding);
    if ((parent?.plugin ?? this.options.bindings[binding]?.plugin) !== plugin)
      throw new Error('Modification identity mismatch');
    if (parent) {
      const artifact = parseArtifact(
        await this.options.readSource?.(string(parent.ref)),
      );
      if (artifact.digest !== parent.digest || artifact.metadata.id !== plugin)
        throw new Error('Invalid parent source identity');
      return privateSource(
        {
          files: artifact.files,
          entry: string(artifact.lock.entry),
          pluginId: plugin,
          sourceDigest: artifact.sourceDigest,
          implementationDigest: artifact.digest,
          resources: strings(object(artifact.lock.dependencies).resources),
          readonly: Object.keys(artifact.files).filter((p) =>
            /^src\/(?:contracts|shared|plugins\/shared)\//.test(p),
          ),
        },
        helpers,
      );
    }
    if (!this.options.source) throw new Error('Missing source resolver');
    return privateSource(await this.options.source(plugin), helpers);
  }
  private current(tree: FileTreeArtifact): PluginChange[] {
    const registration = tree.files.find((f) => f.path === manifest);
    if (!registration) return [];
    const changes = this.manifests.get(digest(registration));
    if (!changes) throw new Error('Unauthorized registration metadata');
    return changes;
  }
  async graph(
    changes: PluginChange[],
    phase: 'draft' | 'final',
    used?: Set<string>,
    snapshot = this.options.parentPlugins,
  ) {
    const { contractFor, bindings, runtime } = this.options;
    const parent = contractFor
      ? Object.fromEntries(
          Object.keys(bindings).map((k) => [k, contractFor(k)]),
        )
      : {};
    const staged = new Set(changes.map((item) => item.binding));
    const effective = [...changes];
    for (const [binding, raw] of Object.entries(snapshot ?? {})) {
      if (staged.has(binding)) continue;
      const row = object(raw);
      const artifact = parseArtifact(
        await this.options.readSource?.(string(row.ref)),
      );
      if (artifact.digest !== row.digest || artifact.metadata.id !== row.plugin)
        throw new Error('Invalid retained plugin identity');
      const action = row.action;
      if (action !== 'add' && action !== 'modify' && action !== 'replace')
        throw new Error('Invalid retained plugin action');
      effective.push({
        binding,
        artifact,
        action,
        config: object(row.config),
        plugin: artifact.metadata.id,
      });
    }
    return resolvePluginBindings(
      effective.map((c) => ({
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
    const registration = tree.files.find((f) => f.path === manifest);
    const { journal } = this.options;
    if (registration && journal && !this.manifests.has(digest(registration))) {
      const saved = await journal.facts.read(
        'plugin-drafts',
        digest([this.options.id, registration]),
      );
      if (
        saved.experimentId !== journal.experimentId ||
        saved.draft !== this.options.id ||
        !Array.isArray(saved.changes)
      )
        throw new Error('Unverified development snapshot');
      const changes: PluginChange[] = [];
      for (const item of saved.changes) {
        const row = object(item);
        const artifact = parseArtifact(
          await journal.artifacts.readJson(string(row.ref)),
        );
        const plugin = identifier(row.plugin),
          binding = identifier(row.binding);
        if (artifact.metadata.id !== plugin || row.digest !== artifact.digest)
          throw new Error('Invalid saved preview');
        const action = this.authorize(
          binding,
          artifact.metadata.contract,
          row.action === 'modify',
        );
        this.sources.set(plugin, artifact.metadata.contract);
        changes.push({
          binding,
          plugin,
          action,
          artifact,
          config: object(row.config),
        });
      }
      this.manifests.set(digest(registration), changes);
    }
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
      if (
        this.authorize(
          binding,
          artifact.metadata.contract,
          change.action === 'modify',
        ) !== change.action
      )
        throw new Error('Plugin authorization changed');
      verifyPluginArtifact(artifact);
      if (
        pluginInputDigest({
          files: sourceFiles(tree, plugin),
          config,
          entry: string(artifact.lock.entry),
          npm: this.options.runtime.npm,
          resources: strings(object(artifact.lock.dependencies).resources),
        }) !== artifact.inputDigest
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
    const bindingNames = Object.keys(bindings).filter(
      (k) => !k.startsWith('_'),
    );
    const view = { draftId, snapshot, bindingNames, ...summary(changes) };
    if (name === 'plugin_inspect' || name === 'plugin_diff')
      return {
        result: {
          ...view,
          workspaces: [...this.sources.keys()],
          permissions: this.permissions(tree),
          definitions: bindingNames
            .filter(
              (k) =>
                !k.startsWith('_') &&
                !this.options.grants.immutable.includes(k),
            )
            .map((k) => ({
              binding: k,
              plugin: this.parent(k)?.plugin ?? bindings[k]!.plugin,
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
        input.source !== true &&
        (this.options.reservedIds?.includes(plugin) ||
          Object.values(bindings).some((b) => b.plugin === plugin) ||
          Object.keys(this.options.parentPlugins ?? {}).some(
            (k) => this.parent(k)?.plugin === plugin,
          ))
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
      this.authorize(binding, contract, input.source === true);
      if (input.source === true && binding) {
        const copy = await this.copy(
          binding,
          plugin,
          strings(input.privateHelpers ?? []),
        );
        this.copies.set(plugin, { snapshot: copy, binding });
        this.sources.set(plugin, contract);
        return {
          result: {
            ...view,
            workspace: 'plugins/' + plugin,
            entry: copy.entry,
            readonly: copy.readonly,
            resources: copy.resources,
            sourceDigest: copy.sourceDigest,
          },
          edits: Object.entries(copy.files).map(([p, body]) =>
            textFile('plugins/' + plugin + '/' + p, body),
          ),
        };
      }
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
    const copy = this.copies.get(plugin);
    if (copy && copy.binding !== binding)
      throw new Error('Modification binding mismatch');
    const action = this.authorize(binding, target, !!copy);
    const pending = changes.filter((c) => c.binding !== binding);
    if (
      action === 'add' &&
      name === 'plugin_bind' &&
      !this.remainingSlots(pending)
    )
      throw new Error('maxAddedBindings exceeded');
    const files = sourceFiles(tree, plugin);
    const { buildPlugin, pluginInputDigest } = await import(
      '../services/plugin-execution/build.js'
    );
    if (copy)
      for (const path of copy.snapshot.readonly)
        if (files[path] !== copy.snapshot.files[path])
          throw new Error('Read-only dependency ' + path);
    const resources = strings(
      input.resources ?? copy?.snapshot.resources ?? [],
    );
    const build = {
      files,
      config,
      npm: runtime.npm,
      resources,
      entry: copy?.snapshot.entry,
    };
    const key = pluginInputDigest(build);
    let artifact = this.artifacts.get(key);
    if (!artifact) {
      artifact = await buildPlugin(
        {
          ...build,
          execution: runtime.execution,
          timeoutMs: runtime.workerTimeoutSeconds * 1000,
        },
        signal,
        async (timing) => {
          const journal = this.options.journal;
          if (journal)
            await journal.facts.write('plugin-builds', randomUUID(), {
              experimentId: journal.experimentId,
              draftId,
              plugin,
              inputDigest: key,
              ...timing,
            });
        },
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
      dependencies: await this.graph(next, 'draft'),
    };
    const file = textFile(
      manifest,
      JSON.stringify({ draftId, ...summary(next) }, null, 2) + '\n',
    );
    if (this.options.journal) {
      const { facts, artifacts, experimentId } = this.options.journal;
      const changes = await Promise.all(
        next.map(async ({ artifact, ...item }) => ({
          ...item,
          digest: artifact.digest,
          ref: await artifacts.putJson(artifact),
        })),
      );
      await facts.write('plugin-drafts', digest([draftId, file]), {
        experimentId,
        draft: draftId,
        changes,
      });
    }
    this.manifests.set(digest(file), next);
    return { result, edits: [file] };
  }
}
