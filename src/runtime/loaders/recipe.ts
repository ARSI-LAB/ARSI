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
  resolveTrustLock,
  graderDigest,
  type TrustLock,
  type TrustOptions,
} from './trust.js';
import {
  harnessCredentials,
  isHarnessEvaluation,
} from '../../plugins/shared/evaluator-adapter/harness-credentials.js';
import type { NativeInputs } from './native-inputs.js';
import { dirname, resolve } from 'node:path';
import type { JsonObject, JsonValue } from '../../contracts/json.js';
import {
  policyExecutionSchema,
  recipeDeclarationSchema,
  type WatchdogConfig,
  type RecipeDeclaration,
} from '../../contracts/recipe.js';
import { applicationContract } from '../../contracts/plugin-types/application.js';
import { object, string, freezeSnapshot, digest } from '../../shared/json.js';
import { parseConfig, validate } from '../../shared/schema.js';
import { Policy } from '../policy/index.js';
import { validateTemplate } from '../compiler/scope.js';
import type { Registry } from '../registry/index.js';
import {
  validateRuntimeEvolution,
  evolutionAgentBinding,
  type MemoryConfig,
  type ReflectionConfig,
} from '../evolution/validation.js';
import type { RuntimeEvolutionKind } from '../../contracts/runtime-evolution.js';
import { selectAgentRef } from './agent-binding.js';
import {
  loadStrategy,
  strategyBindings,
  type StrategySource,
} from './strategy.js';
import { Binding } from './binding.js';
import { resolveConfig } from './config.js';
import {
  inspectHarnessBinding,
  prepareHarnessRecipe,
} from './harness-recipe.js';
import { shorthandIdentity } from './greedy-recipe.js';
import { readYaml } from '../../shared/yaml.js';

export interface RecipeLoadOptions {
  lockedTrust?: JsonObject;
  packageInputs?: TrustLock['packageInputs'];
  localRegistry?: Registry;
  runtimeLock?: JsonObject;
  nativeInputs?: NativeInputs;
  sourcePath?: string;
  lockedEvolution?: boolean;
  rootDirectory?: string;
  runtimeDirectory?: string;
  /** A locked Policy definition supplied by Runtime during recovery. */
  policy?: Policy;
  lockedStrategy?: StrategySource;
  /** Supplied by Runtime when loading immutable experiment definitions. */
  memory?: MemoryConfig;
  reflection?: ReflectionConfig;
}

function parseBudget(value: unknown): Record<string, number> {
  const budget: Record<string, number> = {};
  for (const [key, limit] of Object.entries(
    object(value ?? {}, 'recipe.budget'),
  )) {
    if (typeof limit !== 'number' || !Number.isFinite(limit) || limit < 0)
      throw new Error(
        `recipe.budget.${key}: expected a finite nonnegative number`,
      );
    if (
      [
        'operations',
        'evaluationRuns',
        'evaluationTasks',
        'elapsedWallMs',
        'cleanupReserveMs',
      ].includes(key)
    ) {
      if (!Number.isSafeInteger(limit))
        throw new Error(
          `recipe.budget.${key}: expected a nonnegative safe integer`,
        );
      if (key.endsWith('Ms') && (limit <= 0 || limit > 2147483647))
        throw new Error(
          `recipe.budget.${key}: expected a positive integer within the timer limit`,
        );
    }
    budget[key] = limit;
  }
  return budget;
}

/** An assembled definition. Loading does not create an Application or plugin instance. */
export class Recipe {
  readonly schemaVersion = 'rsi.recipe/v1';
  readonly trust?: TrustLock;
  readonly security: TrustOptions;
  readonly id: string;
  readonly description: string | undefined;
  readonly sourcePath: string;
  readonly requestedRuntime: JsonObject | undefined;
  readonly application: Binding;
  readonly policyExecution?: RecipeDeclaration['policyExecution'];
  readonly policy: Policy;
  readonly policyConfig: JsonObject;
  readonly policyInput: JsonObject;
  readonly bindings: Readonly<Record<string, Binding>>;
  readonly localRegistry?: Registry;
  readonly strategySource?: StrategySource;
  readonly delivery?: RecipeDeclaration['delivery'];
  readonly budget: Readonly<Record<string, number>>;
  readonly memory: MemoryConfig | undefined;
  readonly reflection: ReflectionConfig | undefined;
  readonly watchdog: WatchdogConfig | false;
  readonly disabledEvolution: readonly RuntimeEvolutionKind[];

  private readonly evolutionDeclarations: JsonObject;

  get evidenceDataset(): JsonValue | undefined {
    const splits = this.security.evaluationProtocol?.splits;
    return splits
      ? {
          trainTaskIds: splits.train,
          validationTaskIds: splits.validation,
          testTaskIds: splits.test,
        }
      : this.policyConfig.dataset;
  }

  private constructor(options: {
    trust?: TrustLock;
    security: TrustOptions;
    evolutionDeclarations: JsonObject;
    requestedRuntime: JsonObject | undefined;
    id: string;
    description?: string;
    sourcePath: string;
    application: Binding;
    policyExecution?: RecipeDeclaration['policyExecution'];
    policy: Policy;
    policyConfig: JsonObject;
    policyInput: JsonObject;
    bindings: Record<string, Binding>;
    localRegistry?: Registry;
    strategySource?: StrategySource;
    delivery?: RecipeDeclaration['delivery'];
    budget: Record<string, number>;
    memory?: MemoryConfig;
    reflection?: ReflectionConfig;
    watchdog: WatchdogConfig | false;
    disabledEvolution: RuntimeEvolutionKind[];
  }) {
    this.evolutionDeclarations = freezeSnapshot(options.evolutionDeclarations);
    this.localRegistry = options.localRegistry;
    this.trust = options.trust;
    this.security = freezeSnapshot(options.security);
    this.requestedRuntime =
      options.requestedRuntime && freezeSnapshot(options.requestedRuntime);
    this.id = options.id;
    this.description = options.description;
    this.sourcePath = options.sourcePath;
    this.application = options.application;
    this.policyExecution = freezeSnapshot(options.policyExecution);
    this.policy = options.policy;
    this.policyConfig = freezeSnapshot(options.policyConfig);
    this.policyInput = freezeSnapshot(options.policyInput);
    this.bindings = Object.freeze(options.bindings);
    this.strategySource =
      options.strategySource && freezeSnapshot(options.strategySource);
    this.delivery = options.delivery && freezeSnapshot(options.delivery);
    this.budget = Object.freeze(options.budget);
    this.disabledEvolution = Object.freeze(options.disabledEvolution);
    this.watchdog = options.watchdog && freezeSnapshot(options.watchdog);
    this.memory =
      options.memory && freezeSnapshot(structuredClone(options.memory));
    this.reflection =
      options.reflection === undefined
        ? undefined
        : freezeSnapshot(structuredClone(options.reflection));
    Object.freeze(this);
  }

  static async load(
    path: string,
    registry: Registry,
    options: RecipeLoadOptions = {},
  ): Promise<Recipe> {
    return Recipe.fromJSON(await readYaml(path), registry, {
      ...options,
      sourcePath: resolve(path),
    });
  }

  static async fromJSON(
    value: unknown,
    registry: Registry,
    options: RecipeLoadOptions = {},
  ): Promise<Recipe> {
    const sourcePath = resolve(options.sourcePath ?? 'recipe.yaml');
    const raw = object(structuredClone(value), 'recipe');
    const selection: { previous?: JsonObject; requested?: JsonObject } =
      options.runtimeLock ? { previous: options.runtimeLock } : {};
    const short = shorthandIdentity(raw);
    if (!short) validate(recipeDeclarationSchema, raw, 'recipe');
    const data =
      options.policy && !short
        ? raw
        : await prepareHarnessRecipe(
            raw,
            sourcePath,
            selection,
            options.nativeInputs,
          );
    if (short) validate(recipeDeclarationSchema, data, 'recipe');
    const directory = dirname(sourcePath);
    const selectedPolicy = object(data.policy, 'recipe.policy');
    const delivery = data.delivery && object(data.delivery, 'recipe.delivery');
    const runtime =
      options.runtimeDirectory ??
      resolve(options.rootDirectory ?? directory, '.rsi');
    if (
      selectedPolicy.file !== undefined &&
      ['id', 'revision', 'package'].some((k) => selectedPolicy[k] !== undefined)
    )
      throw new Error(
        'policy.file cannot be combined with id, revision or package',
      );
    const strategySource = await loadStrategy(
      selectedPolicy,
      directory,
      runtime,
      options.lockedStrategy,
    );
    const manifest = strategySource?.manifest;
    const supplied =
      options.policy ??
      (manifest && typeof object(manifest.body).source === 'string'
        ? new Policy(
            { typescript: object(manifest.body).source },
            {
              contracts: registry,
              sourcePath: resolve(directory, 'policy.ts'),
            },
          )
        : undefined) ??
      (selectedPolicy.file !== undefined
        ? await Policy.load(
            resolve(directory, string(selectedPolicy.file)),
            registry,
          )
        : undefined);
    const policyId = string(
      selectedPolicy.id ?? manifest?.policyId ?? supplied?.id,
      'recipe.policy.id',
    );
    const registered =
      supplied ?? (await Policy.load(registry.policy(policyId), registry));
    const policy = manifest
      ? registered.withBody(
          object(manifest.body),
          object(manifest.plugins ?? {}),
        )
      : registered;
    const execution =
      data.policyExecution === undefined
        ? undefined
        : parseConfig<NonNullable<RecipeDeclaration['policyExecution']>>(
            policyExecutionSchema,
            data.policyExecution,
            'policyExecution',
          );
    if (policy.isTypescript) {
      if (!execution)
        throw new Error('TS Policy requires explicit policyExecution trust');
      if (data.evaluationProtocol || data.pluginRuntime || data.evolutionScope)
        throw new Error(
          'TS Policy does not yet support evaluationProtocol or plugin evolution',
        );
    }
    if (policy.id !== policyId)
      throw new Error(
        `recipe.policy.id: registered ${policyId} selects Policy ${policy.id}`,
      );
    const policyConfig = structuredClone(
      object(selectedPolicy.config ?? {}, 'recipe.policy.config'),
    );
    validate(policy.configSchema, policyConfig, 'recipe.policy.config');
    const resolvedPolicyConfig = resolveConfig(
      policyConfig,
      directory,
      policy.configSchema,
    );
    const policyInput = structuredClone(
      object(selectedPolicy.input ?? {}, 'recipe.policy.input'),
    );
    validateTemplate(
      policyInput,
      {
        names: ['application', 'config'],
        frames: [],
        parallel: false,
        loopDepth: 0,
      },
      'recipe.policy.input',
    );
    const defaults = object(
      policy.defaults.bindings ?? {},
      'policy.defaults.bindings',
    );
    const provided = object(data.bindings ?? {}, 'recipe.bindings');
    const imported = manifest
      ? await strategyBindings(
          manifest,
          selectedPolicy,
          registered,
          registry,
          provided,
          runtime,
        )
      : undefined;
    const security: TrustOptions = {};
    for (const field of [
      'pluginRuntime',
      'evolutionScope',
      'evaluationProtocol',
    ] as const)
      if (data[field] !== undefined)
        Object.assign(security, { [field]: data[field] });
    const protocol = security.evaluationProtocol;
    if (protocol) {
      if (delivery && delivery.baselineMeasurementRef !== undefined)
        throw new Error(
          'delivery.baselineMeasurementRef is not supported with evaluationProtocol',
        );
      const { evaluator } = protocol;
      const registered = registry.get(evaluator.plugin);
      validate(
        registered.configSchema,
        evaluator.config,
        'evaluationProtocol.evaluator.config',
      );
      evaluator.config = resolveConfig(
        evaluator.config,
        directory,
        registered.configSchema,
      );
      if (
        policy.id === 'policy.wikiskill' &&
        resolvedPolicyConfig.stopAtScore != null
      )
        throw new Error(
          'stopAtScore requires feedback unavailable to this Policy',
        );
    }
    const graderResources = protocol
      ? await graderDigest(protocol, registry)
      : undefined;
    let localRegistry = options.localRegistry;
    let packageInputs = options.packageInputs;
    if (
      manifest?.plugins ||
      Object.values(provided).some(
        (value) => object(value).package !== undefined,
      )
    ) {
      const { loadPackages } = await import('./plugin-packages.js');
      if (
        options.lockedTrust &&
        (options.lockedTrust.optionsDigest !== digest(security) ||
          options.lockedTrust.graderResources !== graderResources)
      )
        throw new Error(
          'Retry cannot change the locked experiment trust boundary',
        );
      const loaded = await loadPackages(
        provided,
        manifest,
        policy,
        registered,
        directory,
        registry,
        security.pluginRuntime,
        security.evaluationProtocol,
        security.evolutionScope,
        options.lockedTrust,
      );
      localRegistry = loaded?.registry;
      packageInputs = loaded?.inputs;
    }
    if (localRegistry) registry = localRegistry;
    for (const name of [...Object.keys(defaults), ...Object.keys(provided)]) {
      if (!Object.hasOwn(policy.requirements, name))
        throw new Error(
          `Binding ${name} is not declared in Policy ${policy.id} require`,
        );
    }
    const application = Binding.resolve({
      name: 'application',
      required: applicationContract,
      registry,
      override: { declaration: data.application, directory },
    });
    const applicationData = application.toJSON();
    const bindings: Record<string, Binding> = {};
    for (const name of Object.keys(policy.requirements)) {
      bindings[name] = Binding.fromPolicy(
        name,
        policy,
        registry,
        provided,
        directory,
        applicationData,
        imported?.get(name),
      );
    }
    // Policy defaults and Recipe overrides have now been merged.
    const evaluator = bindings.evaluator;
    if (
      evaluator &&
      isHarnessEvaluation(application.pluginId, evaluator.pluginId)
    ) {
      harnessCredentials(evaluator.config);
      if (!short && !options.policy && !selection.requested) {
        const config = await inspectHarnessBinding(
          { ...applicationData },
          { ...evaluator.toJSON() },
          directory,
          selection,
        );
        if (config) bindings.evaluator = evaluator.withConfig(config);
      }
    }
    const watchdog = data.watchdog as WatchdogConfig | false;
    if (watchdog && watchdog.agentRef !== undefined)
      selectAgentRef(policy, watchdog.agentRef, 'watchdog.agentRef');
    const budget = parseBudget(data.budget);
    const source = {
      policy,
      recipeDirectory: directory,
      bindings,
      registry,
      rootDirectory: options.rootDirectory,
      runtimeDirectory: options.runtimeDirectory,
      importedTriggers: manifest ? object(manifest.triggers) : undefined,
    };
    const memory =
      options.memory ??
      (options.lockedEvolution
        ? undefined
        : await validateRuntimeEvolution('memory', {
            ...source,
            override: data.memory,
            memoryEnabled: false,
          }));
    const reflection =
      options.reflection ??
      (options.lockedEvolution
        ? undefined
        : await validateRuntimeEvolution('reflection', {
            ...source,
            override: data.reflection,
            memoryEnabled: !!memory,
          }));
    if (policy.isTypescript && reflection?.strategy) {
      if (
        !policy.checkpoints?.length ||
        reflection.strategy.state ||
        reflection.strategy.triggers
      )
        throw new Error(
          'TS Policy evolution requires checkpoints and fixed state and triggers',
        );
    }
    const agentBinding = memory?.agentBinding ?? reflection?.agentBinding;
    if (agentBinding)
      bindings[evolutionAgentBinding] = Binding.resolve({
        name: evolutionAgentBinding,
        required: registry.contract('contract.agent'),
        registry,
        override: { declaration: agentBinding, directory },
      });
    const disabledEvolution: RuntimeEvolutionKind[] = [];
    if (!memory) disabledEvolution.push('memory');
    if (!reflection) disabledEvolution.push('reflection');
    const evolutionDeclarations: JsonObject = {};
    if (data.memory !== undefined) evolutionDeclarations.memory = data.memory;
    if (data.reflection !== undefined)
      evolutionDeclarations.reflection = data.reflection;
    const trust = resolveTrustLock({
      graderResources,
      options: security,
      packageInputs,
      bindings,
      reflection,
      registry,
      memory: memory?.plugin,
    });
    return new Recipe({
      security,
      policyExecution: execution,
      trust,
      strategySource,
      localRegistry,
      requestedRuntime: selection.requested,
      evolutionDeclarations,
      id: string(data.id, 'recipe.id'),
      ...(data.description === undefined
        ? {}
        : { description: String(data.description) }),
      sourcePath,
      application,
      policy,
      policyConfig: resolvedPolicyConfig,
      policyInput,
      bindings,
      budget,
      ...(delivery
        ? {
            delivery: {
              candidateRef: string(delivery.candidateRef),
              measurementRef: string(delivery.measurementRef),
              ...(delivery.baselineMeasurementRef !== undefined && {
                baselineMeasurementRef: string(delivery.baselineMeasurementRef),
              }),
            },
          }
        : {}),
      disabledEvolution,
      watchdog,
      ...(memory === undefined ? {} : { memory }),
      ...(reflection === undefined ? {} : { reflection }),
    });
  }

  toJSON(): JsonObject {
    return {
      schemaVersion: this.schemaVersion,
      id: this.id,
      ...(this.description === undefined
        ? {}
        : { description: this.description }),
      application: { ...this.application.toJSON() },
      policy: {
        id: this.policy.id,
        config: structuredClone(this.policyConfig),
        input: structuredClone(this.policyInput),
      },
      bindings: Object.fromEntries(
        Object.entries(this.bindings)
          .filter(([name]) => name !== evolutionAgentBinding)
          .map(([name, binding]) => [name, { ...binding.toJSON() }]),
      ),
      ...(this.delivery ? { delivery: { ...this.delivery } } : {}),
      budget: { ...this.budget },
      watchdog: this.watchdog && { ...this.watchdog },
      ...structuredClone(this.evolutionDeclarations),
      ...(this.policyExecution
        ? { policyExecution: structuredClone(this.policyExecution) }
        : {}),
      ...structuredClone(this.security),
    };
  }
}
