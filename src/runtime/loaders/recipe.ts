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
  graderPaths,
  type TrustLock,
  type TrustOptions,
} from './trust.js';
import {
  harnessCredentials,
  isHarnessEvaluation,
} from '../../plugins/shared/evaluator-adapter/harness-credentials.js';
import type { NativeInputs } from './native-inputs.js';
import { isResourceUrl } from '../../shared/paths.js';
import { basename, dirname, resolve } from 'node:path';
import type { JsonObject, JsonValue } from '../../contracts/json.js';
import {
  policyExecutionSchema,
  strategyPermissionsSchema,
  recipeDeclarationSchema,
  type WatchdogConfig,
  type RecipeDeclaration,
} from '../../contracts/recipe.js';
import { applicationContract } from '../../contracts/plugin-types/application.js';
import {
  object,
  string,
  strings,
  freezeSnapshot,
  digest,
} from '../../shared/json.js';
import { parseConfig, validate } from '../../shared/schema.js';
import type { Policy } from '../policy/index.js';
import type { Registry } from '../registry/index.js';
import {
  validateRuntimeEvolution,
  readEvolutionResources,
  evolutionAgentBinding,
  type MemoryConfig,
  type ReflectionConfig,
} from '../evolution/validation.js';
import type { RuntimeEvolutionKind } from '../../contracts/runtime-evolution.js';
import { selectAgentRef } from './agent-binding.js';
import type { StrategySource } from './strategy.js';
import { Binding } from './binding.js';
import { resolveConfig } from './config.js';
import {
  inspectHarnessBinding,
  prepareHarnessRecipe,
} from './harness-recipe.js';
import { shorthandIdentity } from './greedy-recipe.js';
import { readYaml } from '../../shared/yaml.js';
import { loadStrategyDirectory } from './strategy-directory.js';
import { containsPath, directSourcePath } from './strategy-files.js';

import { resolveStrategyConfig, sealStrategy } from './strategy-config.js';

export interface RecipeLoadOptions {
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
  /** Experiment-owned copies used by the independent grader. */
  lockedGrader?: JsonObject;
  /** Parent supplied when checking an edited revision. */
  parentStrategy?: StrategySource;
  checkStrategy?: boolean;
  expectedStrategyDirectory?: string;
  /** Doctor reports Application directories containing the Strategy as path errors. */
  diagnoseResources?: Set<string>;
  signal?: AbortSignal;
  /** Supplied by Runtime when loading immutable experiment definitions. */
  memory?: MemoryConfig;
  reflection?: ReflectionConfig;
}

export function recipeRequest(data: JsonObject): string {
  const {
    budget: _budget,
    id: _id,
    description: _description,
    ...fixed
  } = data;
  return digest(fixed);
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
  readonly request: string;
  readonly requestedRuntime: JsonObject | undefined;
  readonly application: Binding;
  readonly policyExecution?: RecipeDeclaration['policyExecution'];
  readonly permissions?: RecipeDeclaration['permissions'];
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
    request: string;
    application: Binding;
    policyExecution?: RecipeDeclaration['policyExecution'];
    permissions?: RecipeDeclaration['permissions'];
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
    this.request = options.request;
    this.application = options.application;
    this.policyExecution = freezeSnapshot(options.policyExecution);
    this.permissions = freezeSnapshot(options.permissions);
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
    const trustedRegistry = registry;
    const sourcePath = resolve(options.sourcePath ?? 'recipe.yaml');
    const raw = object(structuredClone(value), 'recipe');
    const request = recipeRequest(raw);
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
      resolve(options.rootDirectory ?? process.cwd(), '.rsi');
    const execution =
      data.policyExecution === undefined
        ? undefined
        : parseConfig<NonNullable<RecipeDeclaration['policyExecution']>>(
            policyExecutionSchema,
            data.policyExecution,
            'policyExecution',
          );
    const permissions =
      data.permissions === undefined
        ? undefined
        : parseConfig<NonNullable<RecipeDeclaration['permissions']>>(
            strategyPermissionsSchema,
            data.permissions,
            'permissions',
          );
    if (
      selectedPolicy.path === undefined &&
      (selectedPolicy.include !== undefined ||
        selectedPolicy.exclude !== undefined)
    )
      throw new Error('policy.include and policy.exclude require policy.path');
    if (
      (selectedPolicy.path !== undefined || data.reflection) &&
      execution?.trust !== 'strategy'
    )
      throw new Error(
        'Explicit policyExecution.trust: strategy is required for local Strategies and Strategy evolution',
      );
    const provided = object(data.bindings ?? {}, 'recipe.bindings');
    const location =
      selectedPolicy.path !== undefined
        ? resolve(directory, string(selectedPolicy.path))
        : options.policy || options.lockedStrategy
          ? '.'
          : registry.policy(string(selectedPolicy.id));
    if (selectedPolicy.path !== undefined && basename(location) === 'policy.ts')
      throw new Error('policy.path selects the directory containing policy.ts');
    if (options.expectedStrategyDirectory) {
      const expected = await directSourcePath(
        resolve(options.expectedStrategyDirectory),
      );
      if (!expected || expected !== (await directSourcePath(resolve(location))))
        throw new Error('The Recipe selects a different Policy');
    }
    // A Policy may share a directory with the Recipe. System inputs never belong
    // in the editable source tree handed to a Reflection agent or exported.
    const systemPaths = [sourcePath];
    const documents = new Map<string, JsonObject>();
    for (const [section, field] of [
      ['watchdog', 'promptFile'],
      ['memory', 'configFile'],
      ['reflection', 'configFile'],
    ] as const) {
      const item = data[section];
      if (item && typeof item === 'object') {
        const file = object(item)[field];
        if (
          typeof file !== 'string' ||
          options.policy ||
          options.lockedEvolution
        )
          continue;
        const path = resolve(directory, file);
        if (section === 'watchdog') systemPaths.push(path);
        else {
          const { document, paths } = await readEvolutionResources(
            section,
            path,
            trustedRegistry,
          );
          documents.set(path, document);
          systemPaths.push(...paths);
        }
      }
    }
    for (const declaration of [
      data.application,
      data.evaluationProtocol && object(data.evaluationProtocol).evaluator,
    ]) {
      if (options.policy || !declaration) continue;
      const { plugin, config } = object(declaration);
      const definition = trustedRegistry.get(string(plugin));
      const params = object(config ?? {});
      for (const field of graderPaths(definition, params)) {
        if (isResourceUrl(field.reference)) continue;
        const path = resolve(directory, field.reference);
        if (
          declaration === data.application &&
          field.kind === 'directory' &&
          containsPath(path, location)
        ) {
          if (!options.diagnoseResources || resolve(location) === path)
            throw new Error(
              'Application resources cannot contain the Strategy directory',
            );
          options.diagnoseResources.add(path);
        } else systemPaths.push(path);
      }
    }
    const loaded = options.policy
      ? undefined
      : await loadStrategyDirectory(location, registry, {
          trust: 'strategy',
          runtimeDirectory: runtime,
          application: object(data.application),
          provided,
          systemPaths,
          diagnoseResources: options.diagnoseResources,
          permissions,
          locked: options.lockedStrategy,
          verifySelection: selectedPolicy.path !== undefined,
          parent: options.parentStrategy,
          include: selectedPolicy.include
            ? strings(selectedPolicy.include)
            : undefined,
          exclude: selectedPolicy.exclude
            ? strings(selectedPolicy.exclude)
            : undefined,
          check: options.checkStrategy,
          signal: options.signal,
        });
    try {
      const localRegistry = loaded?.registry ?? options.localRegistry;
      if (localRegistry) registry = localRegistry;
      const policy = options.policy ?? loaded!.policy;
      const policyId = selectedPolicy.id ?? policy.id;
      if (policy.id !== policyId)
        throw new Error(
          `recipe.policy.id: registered ${policyId} selects Policy ${policy.id}`,
        );
      const { policyConfig: resolvedPolicyConfig, bindings } =
        resolveStrategyConfig(
          policy,
          registry,
          loaded?.config ?? {},
          loaded?.resolved ?? !!options.lockedStrategy,
          {
            config: object(selectedPolicy.config ?? {}, 'recipe.policy.config'),
            bindings: provided,
            complete: !!options.policy && !!options.lockedStrategy,
            directory,
          },
        );
      const policyInput = structuredClone(
        object(selectedPolicy.input ?? {}, 'recipe.policy.input'),
      );
      const security: TrustOptions = {};
      if (data.evaluationProtocol !== undefined)
        Object.assign(security, {
          evaluationProtocol: data.evaluationProtocol,
        });
      const protocol = security.evaluationProtocol;
      if (protocol) {
        const { evaluator } = protocol;
        const registered = trustedRegistry.get(evaluator.plugin);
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
      }
      const graderResources = protocol
        ? await graderDigest(protocol, trustedRegistry, options.lockedGrader)
        : undefined;
      const application = Binding.resolve({
        name: 'application',
        required: applicationContract,
        registry: trustedRegistry,
        override: { declaration: data.application, directory },
      });
      const applicationData = application.toJSON();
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
      if (
        !options.lockedEvolution &&
        watchdog &&
        watchdog.agentRef !== undefined
      )
        selectAgentRef(bindings, watchdog.agentRef, 'watchdog.agentRef');
      const budget = parseBudget(data.budget);
      const source = {
        policy,
        recipeDirectory: directory,
        documents,
        bindings,
        registry,
        rootDirectory: options.rootDirectory,
        runtimeDirectory: options.runtimeDirectory,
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
        registry: trustedRegistry,
      });
      const strategySource =
        loaded && !options.lockedStrategy && !options.diagnoseResources
          ? await sealStrategy(
              loaded.source,
              policy,
              registry,
              resolvedPolicyConfig,
              bindings,
              true,
            )
          : options.lockedStrategy;
      return new Recipe({
        request,
        security,
        policyExecution: execution,
        permissions,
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
                  baselineMeasurementRef: string(
                    delivery.baselineMeasurementRef,
                  ),
                }),
              },
            }
          : {}),
        disabledEvolution,
        watchdog,
        ...(memory === undefined ? {} : { memory }),
        ...(reflection === undefined ? {} : { reflection }),
      });
    } catch (error) {
      await loaded?.registry.dispose();
      throw error;
    }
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
      ...(this.permissions ? { permissions: { ...this.permissions } } : {}),
      ...structuredClone(this.security),
    };
  }
}
