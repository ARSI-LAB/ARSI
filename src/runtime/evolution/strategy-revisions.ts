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

import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import type {
  ArtifactStore,
  Binding as BindingData,
  JsonObject,
} from '../../contracts/index.js';
import {
  parseFileTree,
  type FileTreeArtifact,
} from '../../contracts/models/file-tree.js';
import { object, string, digest, json } from '../../shared/json.js';
import { validate } from '../../shared/schema.js';
import { Binding } from '../loaders/binding.js';
import { resolvePaths } from '../loaders/config.js';
import type { Recipe } from '../loaders/recipe.js';
import type { StrategySource } from '../loaders/strategy.js';
import {
  loadStrategyDirectory,
  logicalPluginId,
  type LoadedStrategy,
} from '../loaders/strategy-directory.js';
import {
  materializeStrategy,
  strategyLayout,
  layoutFile,
} from '../loaders/strategy-files.js';
import type {
  PendingRevision,
  StrategySnapshot,
} from '../policy/strategy-head.js';
import type { PreparedRevision } from '../policy/strategy-runner.js';
import type { Registry } from '../registry/index.js';
import { strategyMigration } from '../registry/strategy-plugin.js';
import { assertServiceAuthority } from './strategy-services.js';
import type { RuntimeEvolutionActivation } from './activation.js';

export type StrategyLimits = {
  policy?: boolean;
  plugins?: { create?: boolean; exclude?: string[] };
};

/** Check imports as well as paths: a helper under plugins/ can also belong to the Policy. */
async function policyFiles(
  tree: FileTreeArtifact,
  entry: string,
): Promise<Set<string>> {
  const { default: ts } = await import('typescript');
  const modules = new Map(tree.files.map((file) => [file.path, file]));
  const seen = new Set<string>();
  function visit(path: string) {
    if (seen.has(path)) return;
    seen.add(path);
    const file = modules.get(path);
    if (!file) return;
    const code = Buffer.from(file.base64, 'base64').toString();
    for (const { fileName } of ts.preProcessFile(code, true, true)
      .importedFiles) {
      if (!fileName.startsWith('.')) continue;
      const target = posix.join(posix.dirname(path), fileName);
      const base = target.replace(/\.[cm]?js$/, '');
      for (const candidate of [
        target,
        base + '.ts',
        base + '.mts',
        base + '.cts',
        base + '.js',
        base + '/index.ts',
        base + '/index.js',
      ])
        if (modules.has(candidate)) visit(candidate);
    }
  }
  visit(entry);
  return seen;
}
export class StrategyRevisions {
  constructor(
    private readonly recipe: Recipe,
    private readonly registry: Registry,
    private readonly activation: RuntimeEvolutionActivation,
    private readonly artifacts: ArtifactStore,
    private readonly directory: string,
    private readonly signal: AbortSignal,
  ) {}

  async read(
    snapshot: StrategySnapshot | PendingRevision,
  ): Promise<StrategySource> {
    const manifest = object(
      await this.artifacts.readJson(string(snapshot.sourceRef)),
    );
    if (manifest.revision !== snapshot.revision)
      throw new Error('Strategy manifest revision mismatch');
    const source = { request: this.recipe.strategySource!.request, manifest };
    strategyLayout(source);
    return source;
  }
  private resolve(loaded: LoadedStrategy) {
    const { policy, registry } = loaded;
    if (policy.id !== this.recipe.policy.id)
      throw new Error('Changing the registered Policy ID is not allowed');
    const bindings: Record<string, BindingData> = {};
    for (const name of Object.keys(policy.requirements)) {
      const binding = Binding.fromPolicy(
        name,
        policy,
        registry,
        {},
        policy.directory,
      );
      bindings[name] = binding.toJSON();
    }
    assertServiceAuthority(this.recipe, bindings, registry);
    const value = structuredClone(loaded.config);
    validate(policy.configSchema, value, 'policy.config');
    validate(
      policy.inputSchema,
      { ...policy.inputDefaults, ...this.recipe.policyInput },
      'policy.input',
    );
    const config = resolvePaths(
      value,
      policy.configSchema,
      () => policy.directory,
    );
    return { bindings, config };
  }

  async check(
    parent: StrategySource,
    raw: FileTreeArtifact,
    limits: StrategyLimits,
    signal: AbortSignal,
  ) {
    const { entry, tree: original } = strategyLayout(parent);
    const tree = parseFileTree(raw);
    const changes = diff(original, tree);
    if (!changes.length) throw new Error('Strategy is unchanged');
    if (changes.includes(layoutFile))
      throw new Error('Strategy layout is fixed');
    const root = posix.dirname(entry);
    if (limits.policy === false) {
      const protectedFiles = await policyFiles(original, entry);
      for (const path of changes) {
        const relative = posix.relative(root, path);
        if (
          protectedFiles.has(path) ||
          (relative !== 'bindings.ts' && !relative.startsWith('plugins/'))
        )
          throw new Error('Policy or shared source is protected: ' + path);
      }
    }
    await mkdir(this.directory, { recursive: true });
    const temporary = await mkdtemp(join(this.directory, 'strategy-draft-'));
    try {
      await materializeStrategy({ entry, tree }, temporary);
      if (entry !== 'policy.ts')
        await writeFile(
          join(temporary, layoutFile),
          JSON.stringify({ entry }),
          { flag: 'wx' },
        );
      const loaded = await loadStrategyDirectory(temporary, this.registry, {
        trust: 'strategy',
        check: true,
        permissions: this.recipe.permissions,
        runtimeDirectory: this.directory,
        parent,
        signal,
        application: object(this.recipe.application.toJSON()),
      });
      try {
        const { bindings } = this.resolve(loaded);
        const previous = this.activation.bindings;
        if (limits.plugins?.create === false) {
          const identify = (id: string) =>
            (id.startsWith('local.') ? 'local:' : 'registered:') +
            logicalPluginId(id);
          const known = new Set(
            Object.entries(previous)
              .filter(([n]) => !n.startsWith('_'))
              .map(([, v]) => identify(v.plugin)),
          );
          for (const [name, binding] of Object.entries(bindings))
            if (
              !Object.hasOwn(previous, name) ||
              !known.has(identify(binding.plugin))
            )
              throw new Error('Creating a plugin is disabled: ' + name);
        }
        for (const name of limits.plugins?.exclude ?? []) {
          const old = previous[name],
            next = bindings[name];
          if (
            !old ||
            !next ||
            old.plugin !== next.plugin ||
            digest(old.config) !== digest(next.config)
          )
            throw new Error('Protected plugin changed: ' + name);
        }
        return { source: loaded.source, changes };
      } finally {
        await loaded.registry.dispose();
      }
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }

  async prepare(
    target: PendingRevision | StrategySnapshot,
    previous?: StrategySnapshot,
  ): Promise<PreparedRevision> {
    if (previous && target.parent !== previous.revision)
      throw new Error('Stale Strategy parent');
    const source = await this.read(target);
    const loaded = await loadStrategyDirectory('.', this.registry, {
      trust: 'strategy',
      locked: source,
      application: object(this.recipe.application.toJSON()),
      runtimeDirectory: this.directory,
      permissions: this.recipe.permissions,
      signal: this.signal,
    });
    try {
      const { policy } = loaded;
      const { bindings, config } = this.resolve(loaded);
      if (policy.implementation.kind !== 'strategy')
        throw new Error('Expected a Strategy');
      let snapshot: StrategySnapshot;
      if (previous) {
        const copy = structuredClone(previous.state);
        const state = policy.implementation.migrateState
          ? object(
              policy.implementation.migrateState(copy),
              'migrated Policy state',
            )
          : copy;
        json(state);
        validate(policy.stateSchema, state, 'policy.state');
        const migrated: JsonObject = {};
        for (const [name, binding] of Object.entries(bindings)) {
          const prior = this.activation.bindings[name];
          const migrate = strategyMigration(
            loaded.registry.get(binding.plugin),
          );
          const old = object(structuredClone(previous.bindings[name] ?? {}));
          const same =
            prior &&
            logicalPluginId(prior.plugin) === logicalPluginId(binding.plugin);
          migrated[name] = migrate
            ? object(migrate(old), 'plugin state')
            : same
              ? old
              : {};
        }
        snapshot = {
          ...previous,
          state,
          bindings: migrated,
          revision: target.revision,
          sourceRef: string(target.sourceRef),
        };
        json(snapshot);
      } else {
        if (!('completed' in target) || !('delivered' in target))
          throw new Error('Invalid active checkpoint');
        snapshot = target as StrategySnapshot;
        validate(policy.stateSchema, snapshot.state, 'policy.state');
      }
      const staged = await this.activation.prepareStrategy(
        bindings,
        target.revision,
        loaded.registry,
      );
      return { policy, config, snapshot, ...staged };
    } finally {
      await loaded.registry.dispose();
    }
  }
}

export function diff(
  before: FileTreeArtifact,
  after: FileTreeArtifact,
): string[] {
  const prev = new Map(before.files.map((f) => [f.path, digest({ ...f })]));
  const next = new Map(after.files.map((f) => [f.path, digest({ ...f })]));
  return [...new Set([...prev.keys(), ...next.keys()])]
    .filter((p) => prev.get(p) !== next.get(p))
    .sort();
}
