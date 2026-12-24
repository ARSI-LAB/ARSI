import { lstat, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { JsonValue } from '../../contracts/json.js';
import {
  runtimeEvolutionFileSchema,
  type RuntimeEvolutionKind,
  type MemoryConfiguration,
  type ReflectionConfiguration,
} from '../../contracts/runtime-evolution.js';
import { digest, object, string } from '../../shared/json.js';
import { configPathFields, isResourceUrl } from '../../shared/paths.js';
import { parseConfig, validate } from '../../shared/schema.js';
import {
  defaultAgentBinding,
  selectAgentRef,
} from '../loaders/agent-binding.js';
import type { Binding } from '../loaders/binding.js';
import { resolveConfig } from '../loaders/config.js';
import { readYaml } from '../../shared/yaml.js';
import { Policy } from '../policy/policy.js';
import type { Registry } from '../registry/index.js';
import { selectParameters } from './parameters.js';
import { libraryName } from '../../shared/experience.js';
import {
  checkShared,
  checkSharedBranch,
  defaultSharedBranch,
} from '../storage/memory-git.js';
import {
  pointerValue,
  selectedResourceFields,
  resolveCoveringRoots,
  type EditableRoot,
} from './resources.js';
import { compileTrigger, stepLocations } from './trigger.js';
import type {
  RuntimeEvolutionObserve,
  MemoryConfig,
  ReflectionConfig,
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

function selectsAll(
  selection: string[] | '*' | undefined,
): selection is '*' | ['*'] {
  return selection === '*' || selection?.[0] === '*';
}

async function editableTargets(
  declaration: ReflectionConfiguration,
  bindings: Resolution['bindings'],
): Promise<ReflectionConfig['targets']> {
  const entries: EditableRoot[] = [];
  const targets: ReflectionConfig['targets'] = {};
  const { include = {}, exclude, parameters = {} } = declaration.targets;
  for (const [key, filter] of Object.entries({ include, exclude, parameters }))
    if (filter)
      checkNames(
        Object.keys(filter),
        Object.keys(bindings),
        'reflection.targets.' + key,
      );
  for (const [name, selection] of Object.entries(include)) {
    const { definition, config } = bindings[name];
    const schema = definition.configSchema;
    const allowed = selectsAll(selection)
      ? configPathFields(schema, config).filter(
          (f) => !isResourceUrl(f.reference),
        )
      : selectedResourceFields(schema, config, selection);
    if (!allowed.length)
      throw new Error(
        `reflection.targets.include.${name}: no local x-rsi-path resources`,
      );
    const omitted = exclude?.[name];
    const omitBinding = selectsAll(omitted);
    const denied = new Set(
      Array.isArray(omitted) && !omitBinding
        ? selectedResourceFields(schema, config, omitted).map((f) => f.pointer)
        : [],
    );
    const resources: string[] = [];
    for (const f of allowed) {
      const path = f.reference;
      if (isResourceUrl(path))
        throw new Error(
          `reflection.targets.include.${name}${f.pointer}: cannot edit a remote URL`,
        );
      if (omitBinding || denied.has(f.pointer)) continue;
      await regularResource(
        path,
        f.kind,
        'reflection.targets.' + name + f.pointer,
      );
      resources.push(f.pointer);
      entries.push({ ...f, path, binding: name });
    }
    if (resources.length) targets[name] = { resources };
  }
  for (const [name, rules] of Object.entries(parameters)) {
    if (selectsAll(exclude?.[name]))
      throw new Error(
        'reflection.targets.parameters cannot select excluded binding ' + name,
      );
    const { definition, config } = bindings[name];
    selectParameters(definition.configSchema, config, rules);
    targets[name] = {
      resources: targets[name]?.resources ?? [],
      parameters: rules,
    };
  }
  if (!Object.keys(targets).length)
    throw new Error(
      'reflection.targets must select at least one editable resource or parameter',
    );
  await resolveCoveringRoots(entries);
  return targets;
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
  const enabled = override ?? fallback;
  if (enabled === false || (kind === 'reflection' && enabled === undefined))
    return undefined;
  const choice = override && typeof override === 'object' ? override : fallback;
  const base =
    choice === override && typeof override === 'object'
      ? source.recipeDirectory
      : policy.resourceDirectory('/defaults/' + kind + '/configFile');
  const file =
    choice && typeof choice === 'object'
      ? resolve(base, string(object(choice).configFile))
      : undefined;
  if (kind === 'reflection' && !file)
    throw new Error(
      'reflection requires a configFile declaring targets.include or targets.parameters. Provide reflection: { configFile } in the Recipe or Policy defaults',
    );
  const raw = file
    ? await readYaml(file).catch((cause: unknown) => {
        throw new Error(kind + '.configFile ' + file + ': ' + String(cause), {
          cause,
        });
      })
    : {};
  const fileSchema = runtimeEvolutionFileSchema(kind);
  const label = kind + (file ? ' ' + file : '');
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
    parsed.declaration.recommendation = false;
  }
  const { declaration } = parsed;
  const directory = file ? dirname(file) : source.recipeDirectory;
  const trigger = compileTrigger(
    parsed.kind === 'memory'
      ? {
          ...parsed.declaration.trigger,
          on:
            parsed.declaration.trigger?.on === 'after-step'
              ? 'after-step'
              : 'loop-iteration',
        }
      : (parsed.declaration.trigger ?? {}),
    policy.flowIndex,
  );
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
  const paths = (ids: string[]) =>
    Array.from(
      new Set(
        ids.flatMap((id) =>
          stepLocations(policy.flowIndex, id).map((x) => x.location),
        ),
      ),
    );
  const observe: RuntimeEvolutionObserve = {
    bindings: includeBindings ?? availableNames,
    ...(excludeBindings ? { excludeBindings } : {}),
    ...(includeSteps ? { steps: paths(includeSteps) } : {}),
    ...(excludeSteps ? { excludeSteps: paths(excludeSteps) } : {}),
    includeBaseline: true,
    includeCandidateDiffs: true,
  };
  const plugin =
    declaration.implementation?.ref ??
    (kind === 'memory' ? 'memory.experience' : 'reflection.agent');
  registry.assertContract(registry.contract('contract.' + kind), plugin, kind);
  const schema = registry.get(plugin).configSchema;
  const config = structuredClone(declaration.implementation?.config ?? {});
  let agentBinding: MemoryConfig['agentBinding'];
  const agentRef = (requested: unknown, field: string): string => {
    const ref = selectAgentRef(policy, requested, field);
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
  const resolvedConfig = resolveConfig(config, directory, schema);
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
    const { include, exclude } = memory.targets ?? {};
    checkNames(include ?? [], names, 'memory.targets.include');
    checkNames(exclude ?? [], names, 'memory.targets.exclude');
    const consumers = (include ?? names).filter((n) => !exclude?.includes(n));
    const rec =
      typeof memory.recommendation === 'object' ? memory.recommendation : {};
    const recommendation: MemoryConfig['recommendation'] =
      memory.recommendation === false
        ? false
        : {
            agentRef:
              rec.agentRef === undefined && typeof config.agentRef === 'string'
                ? config.agentRef
                : agentRef(rec.agentRef, 'memory.recommendation.agentRef'),
            limit: rec.limit ?? 12,
            ...(rec.maxToolCalls === undefined
              ? {}
              : { maxToolCalls: rec.maxToolCalls }),
            timeoutSeconds: rec.timeoutSeconds ?? 600,
          };
    let internal: Policy | undefined;
    if (plugin === 'memory.experience') {
      const policyRef = string(
        config.policyRef,
        'memory.implementation.config.policyRef',
      );
      internal = await Policy.load(registry.policy(policyRef), registry);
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
      ...(internal ? { policy: internal.toJSON() } : {}),
      ...(agentBinding ? { agentBinding } : {}),
      recommendation,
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
    targets: await editableTargets(parsed.declaration, bindings),
  };
  return { ...result, digest: digest(result) };
}
