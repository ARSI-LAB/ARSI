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
import { join } from 'node:path';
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
import {
  pluginSelector,
  resolveStrategyConfig,
  sealStrategy,
} from '../loaders/strategy-config.js';
import type { Recipe } from '../loaders/recipe.js';
import type { StrategySource } from '../loaders/strategy.js';
import {
  loadStrategyDirectory,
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

export class StrategyRevisions {
  constructor(
    private readonly recipe: Recipe,
    private readonly grants: readonly string[],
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
  /** Draft checks, publication and cold recovery share one configuration and identity check. */
  static async resolve(
    loaded: LoadedStrategy,
    policyId: string,
    input: JsonObject,
    grants: readonly string[],
  ): Promise<{
    bindings: Record<string, BindingData>;
    config: JsonObject;
    source: StrategySource;
  }> {
    const { policy, registry } = loaded;
    if (policy.id !== policyId)
      throw new Error('Changing the registered Policy ID is not allowed');
    const { policyConfig: config, bindings: resolved } = resolveStrategyConfig(
      policy,
      registry,
      loaded.config,
      loaded.resolved,
    );
    const bindings: Record<string, BindingData> = Object.fromEntries(
      Object.entries(resolved).map(([name, binding]) => [
        name,
        binding.toJSON(),
      ]),
    );
    assertServiceAuthority(grants, bindings, registry);
    validate(
      policy.inputSchema,
      { ...policy.inputDefaults, ...input },
      'policy.input',
    );
    const source = await sealStrategy(
      loaded.source,
      policy,
      registry,
      config,
      resolved,
      false,
    );
    return { bindings, config, source };
  }

  async check(
    parent: StrategySource,
    raw: FileTreeArtifact,
    signal: AbortSignal,
  ) {
    const { entry, tree: original } = strategyLayout(parent);
    const tree = parseFileTree(raw);
    const changes = diff(original, tree);
    if (!changes.length) throw new Error('Strategy is unchanged');
    if (changes.includes(layoutFile))
      throw new Error('Strategy layout is fixed');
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
        const { tree: checked } = strategyLayout(loaded.source);
        const included = new Set(checked.files.map((file) => file.path));
        for (const file of tree.files)
          if (!included.has(file.path))
            throw new Error('Excluded file in Strategy draft: ' + file.path);
        const { source } = await StrategyRevisions.resolve(
          loaded,
          this.recipe.policy.id,
          this.recipe.policyInput,
          this.grants,
        );
        return { source, changes: diff(original, checked) };
      } finally {
        await loaded.registry.dispose();
      }
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }

  async prepare(
    target: PendingRevision,
    previous: StrategySnapshot,
  ): Promise<PreparedRevision> {
    if (target.parent !== previous.revision)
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
      const { bindings, config } = await StrategyRevisions.resolve(
        loaded,
        this.recipe.policy.id,
        this.recipe.policyInput,
        this.grants,
      );
      if (policy.implementation.kind !== 'strategy')
        throw new Error('Expected a Strategy');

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
        const migrate = strategyMigration(loaded.registry.get(binding.plugin));
        const old = object(structuredClone(previous.bindings[name] ?? {}));
        const same =
          prior &&
          pluginSelector(prior.plugin) === pluginSelector(binding.plugin);
        migrated[name] = migrate
          ? object(migrate(old), 'plugin state')
          : same
            ? old
            : {};
      }
      const snapshot: StrategySnapshot = {
        ...previous,
        state,
        bindings: migrated,
        revision: target.revision,
        sourceRef: string(target.sourceRef),
      };
      json(snapshot);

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
