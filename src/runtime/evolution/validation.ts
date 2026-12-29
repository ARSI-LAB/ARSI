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

import { lstat, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { JsonObject, JsonValue } from '../../contracts/json.js';
import {
  runtimeEvolutionFileSchema,
  type RuntimeEvolutionKind,
  type RuntimeEvolutionTrigger,
  type MemoryConfiguration,
  type ReflectionConfiguration,
} from '../../contracts/runtime-evolution.js';
import { digest, object, string } from '../../shared/json.js';
import { configPathFields, isResourceUrl } from '../../shared/paths.js';
import { parseConfig, validate } from '../../shared/schema.js';
import {
  defaultAgentBinding,
  isTextOnlyAgent,
  selectAgentRef,
  systemAgent,
} from '../loaders/agent-binding.js';
import type { Binding } from '../loaders/binding.js';
import { resolvePaths } from '../loaders/config.js';
import { readYaml } from '../../shared/yaml.js';
import { Policy } from '../policy/policy.js';
import type { Registry } from '../registry/index.js';
import { libraryName } from '../../shared/experience.js';
import {
  checkShared,
  checkSharedBranch,
  defaultSharedBranch,
} from '../storage/memory-git.js';
import { pointerValue } from './resources.js';
import {
  checkCandidateSnapshots,
  type RuntimeEvolutionObserve,
  type MemoryConfig,
  type ReflectionConfig,
} from './schema.js';
export type { MemoryConfig, ReflectionConfig } from './schema.js';
export const evolutionAgentBinding = '_evolutionAgent';

interface Resolution {
  policy: Policy;
  override?: JsonValue;
  backfill?: boolean;
  recipeDirectory: string;
  rootDirectory?: string;
  runtimeDirectory?: string;
  bindings: Readonly<Record<string, Binding>>;
  registry: Registry;
  memoryEnabled: boolean;
  documents?: ReadonlyMap<string, JsonObject>;
}
const defaults = {
  memory: 'memory.experience',
  reflection: 'reflection.agent',
};

async function readEvolutionFile(kind: RuntimeEvolutionKind, file: string) {
  try {
    return await readYaml(file);
  } catch (cause) {
    throw new Error(kind + '.configFile ' + file + ': ' + String(cause), {
      cause,
    });
  }
}

/** Use the same Recipe-owned document for source exclusion and module configuration. */
export async function readEvolutionResources(
  kind: RuntimeEvolutionKind,
  file: string,
  registry: Registry,
): Promise<{ document: JsonObject; paths: string[] }> {
  const document = await readEvolutionFile(kind, file);
  const paths = [file];
  const directory = dirname(file);
  if (kind === 'reflection' && typeof document.goal === 'string')
    paths.push(resolve(directory, document.goal));
  if (document.implementation) {
    const impl = object(document.implementation, kind + '.implementation');
    const config = object(impl.config ?? {}, kind + '.implementation.config');
    const definition = registry.get(string(impl.ref ?? defaults[kind]));
    for (const field of configPathFields(definition.configSchema, config)) {
      if (!isResourceUrl(field.reference))
        paths.push(resolve(directory, field.reference));
    }
  }
  return { document, paths };
}

async function regularResource(
  path: string,
  kind: 'file' | 'directory',
  label: string,
): Promise<void> {
  const info = await lstat(path).catch((cause: unknown) => {
    throw new Error(label + ': cannot read resource ' + path, { cause });
  });
  if (
    info.isSymbolicLink() ||
    !(kind === 'file' ? info.isFile() : info.isDirectory())
  )
    throw new Error(label + ': expected a regular ' + kind + ' at ' + path);
}
function checkNames(
  names: Iterable<string>,
  allowed: readonly string[],
  label: string,
): void {
  for (const name of names)
    if (!allowed.includes(name))
      throw new Error(label + ': unknown binding ' + name);
}

export function validateRuntimeEvolution(
  kind: 'memory',
  source: Resolution,
): Promise<MemoryConfig | undefined>;
export function validateRuntimeEvolution(
  kind: 'reflection',
  source: Resolution,
): Promise<ReflectionConfig | undefined>;
export async function validateRuntimeEvolution(
  kind: RuntimeEvolutionKind,
  source: Resolution,
): Promise<MemoryConfig | ReflectionConfig | undefined> {
  const { policy, registry, bindings, override } = source;
  const fallback = source.backfill ? undefined : policy.defaults[kind];
  const enabled = kind === 'reflection' ? override : (override ?? fallback);
  if (enabled === false) return undefined;
  if (enabled === undefined) {
    if (kind === 'reflection') return undefined;
    // An implicit default must not introduce a model dependency for an
    // Agent-free Policy or give tools to a text-only worker.
    const canQuery = Object.values(bindings).some(
      (binding) => systemAgent(binding) && !isTextOnlyAgent(binding),
    );
    if (!canQuery) return undefined;
  }
  const choice = override && typeof override === 'object' ? override : fallback;
  const settings =
    choice && typeof choice === 'object' ? object(choice) : undefined;
  const file =
    settings?.configFile === undefined
      ? undefined
      : resolve(
          choice === override
            ? source.recipeDirectory
            : policy.resourceDirectory('/defaults/' + kind + '/configFile'),
          string(settings.configFile),
        );
  const inline = settings !== undefined && file === undefined;
  const raw = file
    ? (source.documents?.get(file) ?? (await readEvolutionFile(kind, file)))
    : (settings ?? {});
  const fileSchema = runtimeEvolutionFileSchema(kind);
  const label = kind + (file ? ' ' + file : '');
  if (kind === 'reflection' && Object.hasOwn(raw, 'permissions'))
    throw new Error(
      label +
        ': reflection.permissions is no longer supported. Remove it only after authorizing edits to the whole Strategy.',
    );
  const parsed =
    kind === 'memory'
      ? {
          kind,
          declaration: parseConfig<MemoryConfiguration>(fileSchema, raw, label),
        }
      : {
          kind,
          declaration: parseConfig<ReflectionConfiguration>(
            fileSchema,
            raw,
            label,
          ),
        };
  if (parsed.kind === 'memory' && source.backfill) {
    // Validate the file format, but do not resolve online steps or delivery bindings.
    delete parsed.declaration.trigger;
    parsed.declaration.targets = { include: [] };
    delete parsed.declaration.session;
  }
  const { declaration } = parsed;
  const directory = file
    ? dirname(file)
    : inline
      ? policy.resourceDirectory('/defaults/memory')
      : source.recipeDirectory;
  if (
    declaration.trigger?.on === 'policy-completed' &&
    declaration.trigger.every !== undefined
  )
    throw new Error('trigger.every does not apply to policy-completed');
  if (
    declaration.trigger?.on &&
    !(
      kind === 'reflection'
        ? ['session-completed', 'coordination']
        : ['session-completed', 'policy-completed']
    ).includes(declaration.trigger.on)
  )
    throw new Error(
      kind + '.trigger.on: use session-completed for periodic execution',
    );
  const trigger: RuntimeEvolutionTrigger = {
    on:
      declaration.trigger?.on ??
      (kind === 'reflection' || declaration.trigger?.every !== undefined
        ? 'session-completed'
        : 'policy-completed'),
    every: declaration.trigger?.every ?? (kind === 'reflection' ? 3 : 1),
  };
  const {
    view = 'training',
    includeSteps,
    excludeSteps,
    includeBindings,
    excludeBindings,
  } = declaration.evidence ?? {};
  const names = Object.keys(bindings);
  const evidenceNames = kind === 'reflection' ? [...names, 'memory'] : names;
  const availableNames = source.memoryEnabled ? evidenceNames : names;
  checkNames(
    includeBindings ?? [],
    availableNames,
    kind + '.evidence.includeBindings',
  );
  checkNames(
    excludeBindings ?? [],
    evidenceNames,
    kind + '.evidence.excludeBindings',
  );
  const observe: RuntimeEvolutionObserve = {
    ...(includeBindings
      ? { bindings: includeBindings }
      : kind === 'memory'
        ? { bindings: availableNames }
        : {}),
    ...(excludeBindings ? { excludeBindings } : {}),
    ...(includeSteps ? { steps: includeSteps } : {}),
    ...(excludeSteps ? { excludeSteps: excludeSteps } : {}),
    includeBaseline: true,
    includeCandidateDiffs: true,
  };
  const plugin = declaration.implementation?.ref ?? defaults[kind];
  registry.assertContract(registry.contract('contract.' + kind), plugin, kind);
  const schema = registry.get(plugin).configSchema;
  const config = structuredClone(declaration.implementation?.config ?? {});
  let agentBinding: MemoryConfig['agentBinding'];
  const agentRef = (requested: unknown, field: string): string => {
    const ref = selectAgentRef(bindings, requested, field);
    if (ref !== undefined) return ref;
    agentBinding ??= defaultAgentBinding(
      evolutionAgentBinding,
      registry,
      directory,
    ).toJSON();
    return evolutionAgentBinding;
  };
  if (
    config.agentRef !== undefined ||
    plugin === 'reflection.agent' ||
    plugin === 'memory.experience'
  )
    config.agentRef = agentRef(
      config.agentRef,
      kind + '.implementation.config.agentRef',
    );
  if (plugin === 'memory.experience')
    config.policyRef ??= 'policy.memory.dreaming';
  if (plugin === 'reflection.agent')
    config.prompt ??= fileURLToPath(
      new URL('../../plugins/' + kind + '-agent/prompt.md', import.meta.url),
    );
  validate(schema, config, kind + '.implementation.config');
  const resolvedConfig = resolvePaths(config, schema, (pointer) =>
    inline
      ? policy.resourceDirectory(
          '/defaults/memory/implementation/config' + pointer,
        )
      : directory,
  );
  for (const f of configPathFields(schema, resolvedConfig)) {
    const path = string(pointerValue(resolvedConfig, f.pointer));
    if (!isResourceUrl(path))
      await regularResource(
        path,
        f.kind,
        kind + '.implementation.config' + f.pointer,
      );
  }
  const { timeoutSeconds, ...budget } = declaration.budget ?? {};
  const common = {
    plugin,
    config: resolvedConfig,
    trigger,
    observe,
    evidenceView: view,
    budget: {
      ...budget,
      ...(timeoutSeconds === undefined
        ? {}
        : { elapsedWallMs: timeoutSeconds * 1000 }),
    },
  };
  if (parsed.kind === 'memory') {
    const memory = parsed.declaration;
    const snapshots = memory.evidence?.candidateSnapshots;
    checkCandidateSnapshots(snapshots, view);
    const { include, exclude } = memory.targets ?? {};
    checkNames(include ?? [], names, 'memory.targets.include');
    checkNames(exclude ?? [], names, 'memory.targets.exclude');
    const consumers = (include ?? names).filter((n) => !exclude?.includes(n));
    const writers = memory.session?.writers;
    checkNames(
      writers?.bindings ?? [],
      consumers,
      'memory.session.writers.bindings',
    );
    if (memory.history?.some((id) => !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)))
      throw new Error('Invalid memory.history experiment ID');
    let internal: Policy | undefined;
    let memorySource: JsonObject | undefined;
    if (plugin === 'memory.experience') {
      if (
        (source.backfill || memory.dreaming !== false) &&
        isTextOnlyAgent(bindings[string(config.agentRef)])
      )
        throw new Error(
          'memory.implementation.config.agentRef: Dreaming requires an Agent with tools. Select another Agent or disable Dreaming.',
        );
      const policyRef = string(
        config.policyRef,
        'memory.implementation.config.policyRef',
      );
      const location = registry.policy(policyRef);
      {
        const { loadStrategyDirectory } = await import(
          '../loaders/strategy-directory.js'
        );
        const loaded = await loadStrategyDirectory(location, registry, {
          trust: 'strategy',
          runtimeDirectory: source.runtimeDirectory,
        });
        internal = loaded.policy;
        memorySource = { ...loaded.source };
        await loaded.registry.dispose();
      }
      if (
        internal.id !== policyRef ||
        !Object.keys(internal.requirements).length ||
        Object.values(internal.requirements).some(
          (contract) => contract.id !== 'contract.memory.stage',
        )
      )
        throw new Error(
          'memory.implementation.config.policyRef must select a registered Memory Policy with contract.memory.stage.',
        );
    }
    const result = {
      ...common,
      consumers,
      library: libraryName(memory.library),
      ...(memory.shared ? { shared: checkShared(memory.shared) } : {}),
      // Keep the same digest for existing and explicitly defaulted configurations.
      ...(memory.sharedBranch && memory.sharedBranch !== defaultSharedBranch
        ? { sharedBranch: checkSharedBranch(memory.sharedBranch) }
        : {}),
      maxMaterialBytes: memory.evidence?.maxMaterialBytes ?? 262144,
      ...(snapshots ? { candidateSnapshots: snapshots } : {}),
      ...(internal
        ? {
            policy: {
              ...internal.toJSON(),
              ...(memorySource ? { source: memorySource } : {}),
            },
          }
        : {}),
      ...(agentBinding ? { agentBinding } : {}),
      ...(writers ? { writers } : {}),
      ...(memory.history ? { history: memory.history } : {}),
      ...(memory.categories ? { categories: memory.categories } : {}),
      ...(memory.dreaming === false ? { dreaming: false } : {}),
    };
    return { ...result, digest: digest(result) };
  }
  const goalFile = parsed.declaration.goal
    ? resolve(directory, parsed.declaration.goal)
    : fileURLToPath(
        new URL(
          '../../plugins/reflection-agent/goals/generic/prompt.md',
          import.meta.url,
        ),
      );
  await regularResource(goalFile, 'file', 'reflection.goal');
  const goal = new TextDecoder('utf-8', { fatal: true }).decode(
    await readFile(goalFile),
  );
  if (!goal.trim()) throw new Error('reflection.goal is empty: ' + goalFile);
  const result = {
    ...common,
    ...(agentBinding ? { agentBinding } : {}),
    goal,
    goalFile,
    ...(parsed.declaration.evidence?.window
      ? { evidenceWindow: parsed.declaration.evidence.window }
      : {}),
  };
  return { ...result, digest: digest(result) };
}
