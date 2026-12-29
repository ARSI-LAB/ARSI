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

import { savedRuntime } from '../../plugins/shared/evaluator-adapter/runtime-sdk.js';
import { readWatchdog } from '../watchdog/records.js';
import {
  callScope,
  requireService,
  assertTraining,
  trainingTasks,
  applicationScope,
} from './capabilities.js';
import { installer } from '../evolution/plugin-revision.js';
import { graderDigest } from '../loaders/trust.js';
import { OfficialEvaluation, officialBinding } from './official-evaluation.js';
import { verifyBackend } from '../services/plugin-execution/executor.js';
import { grantedFields } from '../evolution/schema.js';
import { verifyFinalMeasurement } from './delivery.js';
import { NativeInputs } from '../loaders/native-inputs.js';
import { optionalFact } from '../../shared/optional-fact.js';
import { dockerAuthConsent } from '../../shared/docker-auth.js';
import { ObservationQueries } from '../services/observation.js';
import {
  ExperimentRecords,
  type ScopedStore,
} from '../storage/experiment-records.js';
import type { HistoryPage } from '../../contracts/observation.js';
import { ExperimentStore, scopeFacts } from '../storage/experiments.js';
import { runWithWatchdog } from '../watchdog/supervisor.js';
import type { WatchdogAttempt } from '../watchdog/live.js';
import type { HostContext, RuntimeOptions } from '../context.js';
import {
  runtimeEvolutionKinds,
  type RuntimeEvolutionKind,
} from '../../contracts/runtime-evolution.js';
import { redactConfiguration } from '../../shared/errors.js';
import { formatDuration } from '../../shared/call-log.js';
import { join, resolve, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { getConfig, getLogger, withContext } from '@logtape/logtape';
import type {
  ArtifactStore,
  FactStore,
  JsonObject,
  JsonValue,
} from '../../contracts/index.js';
import { RuntimeContext } from '../../contracts/runtime/context.js';
import type { ExperimentFinishedEvent } from '../../contracts/runtime/events.js';
import { object, string, digest } from '../../shared/json.js';
import { readYaml } from '../../shared/yaml.js';
import { callIdentity, type CallExecutor, type CallSources } from './calls.js';
import { ExperimentExecution, waitForExecution } from './execution.js';
import {
  withSavedExperiment,
  type SavedExperiment,
} from './saved-experiment.js';
import { acquireExecutionLock, isWatchdogActive } from './execution-lock.js';
import { FileWorkspaces, safeId } from '../storage/index.js';
import type { Registry } from '../registry/index.js';
import { Recipe } from '../loaders/recipe.js';
import { Policy } from '../policy/index.js';
import {
  assertDefinitionLock,
  restoreInstallation,
  definitionArchiveId,
  lockDefinition,
  readResourceOrigins,
} from './definition-lock.js';
import { readExperimentRecord } from './records.js';
import {
  assertRetryShape,
  checkpointedCalls,
  readRetryCalls,
} from './retry.js';
import { BudgetLedger, ExperimentBudgetExceeded } from './budget.js';
import {
  CleanupLifecycle,
  archiveUnresolvedCleanup,
  assertCleanupResolved,
  reconcilePersistedCleanup,
} from './cleanup.js';
import {
  RuntimeEvolutionActivation,
  evolutionSummary,
} from '../evolution/activation.js';
import { exportStrategy, portableRevision } from '../evolution/portable.js';
import { projectionTransitions } from '../evolution/strategy.js';
import { PolicySessions } from '../policy/session.js';
import { SessionStore } from '../storage/session-memory.js';
import { RuntimeEvolutionCoordinator } from '../evolution/coordinator.js';
import {
  experimentBindings,
  isEvolutionBinding,
  prepareEvolutionAgents,
} from '../evolution/bindings.js';
import { lockedEvolution } from '../evolution/schema.js';
import { cycleInvoker } from '../evolution/runner.js';
import {
  acquireResourceGate,
  type ResourceGate,
} from '../evolution/exclusion.js';
import { openSnapshots } from '../evolution/application.js';
import {
  PolicyCheckpoints,
  readPolicyCheckpoint,
} from '../policy/checkpoint.js';
import {
  assertRetryApplicationState,
  executeControlledPolicy,
  PolicyOutputUnavailableError,
  partialPolicyOutput,
  recoverPolicy,
  type BusinessDispatch,
  type PolicyRecovery,
} from '../policy/executor.js';

const logger = getLogger(['arsi', 'runtime', 'manager']);

// The internal worker enters through run() so cancellation and disposal cover every attempt.
export const workerAttempt = Symbol('ARSI worker attempt');

export interface RunSession {
  controller: AbortController;
  id?: string;
}

export interface RunOptions {
  native?: import('../loaders/native-inputs.js').NativeOptions;
  allowNativeAuthInDocker?: boolean;
  [workerAttempt]?: WatchdogAttempt;
  id?: string;
  signal?: AbortSignal;
  resume?: boolean;
  context?: HostContext;
  /** Report settled top-level calls reused from an earlier invocation. */
  onReusedCalls?(receipts: JsonObject[]): void;
  onLogRedactor?(redact: (message: string) => string): void;
}

function publishLogRedactor(
  options: RunOptions,
  source: Recipe | JsonObject,
): void {
  if (!options.onLogRedactor) return;
  try {
    options.onLogRedactor(
      redactConfiguration({
        recipe:
          source instanceof Recipe ? source.toJSON() : (source.recipe ?? null),
        ...Object.fromEntries(
          runtimeEvolutionKinds.map((kind) => [kind, source[kind] ?? null]),
        ),
      }),
    );
  } catch {
    // Diagnostic setup is independent of experiment execution.
  }
}

export interface AttemptOptions extends RunOptions {
  gate?: ResourceGate;
  declaration?: JsonObject;
}

interface ManagerOptions extends RuntimeOptions {
  registry: Registry;
}
/** Older checkpoints hashed only the initial candidate in the Policy application scope. */
function policyApplication(
  locked: JsonObject | undefined,
  initial: JsonObject,
): JsonObject {
  return {
    ...(locked?.policyApplicationConfig === true && {
      config: object(object(locked.recipe).application).config,
    }),
    initialCandidate: initial.initialCandidateRef,
  };
}

export class Manager {
  readonly context: HostContext;
  readonly rootDirectory: string;
  readonly directory: string;
  /** Resolve references only in the experiment that produced them. */
  readonly artifactsFor: (id: string) => ArtifactStore;
  readonly facts: FactStore;
  readonly observations: ObservationQueries;
  private readonly sessions = new Map<Promise<JsonObject>, RunSession>();
  private readonly cleanups = new Map<string, CleanupLifecycle>();
  async dispose(): Promise<void> {
    for (const { controller } of this.sessions.values())
      controller.abort(new Error('Runtime disposed'));
    await Promise.allSettled(this.sessions.keys());
    const results = await Promise.allSettled(
      [...this.cleanups.values()].map(async (cleanup) => {
        await cleanup.observe();
        if (cleanup.released) this.cleanups.delete(cleanup.id);
      }),
    );
    const failures = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    if (failures.length)
      throw new AggregateError(
        failures.map((result) => result.reason),
        'Runtime cleanup failed',
      );
  }

  /** Confirm failed external cleanup was reconciled; never retries plugin disposal. */
  async reconcileCleanup(id: string): Promise<void> {
    safeId(id);
    const cleanup = this.cleanups.get(id);
    if (cleanup && !cleanup.relinquished) {
      await cleanup.reconcile();
      this.cleanups.delete(id);
      return;
    }
    await reconcilePersistedCleanup(
      id,
      this.directory,
      scopeFacts(this.facts, id),
    );
    if (cleanup && this.cleanups.get(id) === cleanup) this.cleanups.delete(id);
  }
  run(recipePath: string, options: RunOptions = {}): Promise<JsonObject> {
    const session: RunSession = { controller: new AbortController() };
    const execute = (attempt: AttemptOptions) =>
      dockerAuthConsent.run(attempt.allowNativeAuthInDocker === true, () => {
        const inputs = new NativeInputs(
          attempt.native,
          attempt.id ? this.artifactsFor(safeId(attempt.id)) : undefined,
        );
        return this.execute(recipePath, attempt, session, inputs).finally(() =>
          inputs.dispose(),
        );
      });
    const job = options[workerAttempt]
      ? execute(options)
      : runWithWatchdog(this, recipePath, options, session, execute);
    return this.track(job, session);
  }
  /** Scope an operation on a recorded experiment to Runtime cancellation and disposal. */
  withSavedExperiment(
    id: string,
    signal: AbortSignal | undefined,
    inspect: (experiment: SavedExperiment) => Promise<JsonObject>,
  ): Promise<JsonObject> {
    const controller = new AbortController();
    const combined = signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal;
    return this.track(
      withSavedExperiment(this, safeId(id), controller, combined, inspect),
      { controller },
    );
  }
  private track(
    job: Promise<JsonObject>,
    session: RunSession,
  ): Promise<JsonObject> {
    this.sessions.set(job, session);
    const finished = () => this.sessions.delete(job);
    void job.then(finished, finished);
    return job;
  }
  constructor(readonly options: ManagerOptions) {
    this.rootDirectory = resolve(options.rootDirectory ?? process.cwd());
    this.directory = resolve(
      options.directory ?? join(this.rootDirectory, '.rsi'),
    );
    const files = new ExperimentStore(this.directory, options.artifactsFor);
    this.facts = options.facts ?? files;
    this.artifactsFor = (id) => files.forExperiment(id).artifacts;
    this.observations = new ObservationQueries(
      this.facts,
      this.artifactsFor,
      this.directory,
    );
    this.context = (options.context ?? new RuntimeContext()).extend({
      rootDirectory: this.rootDirectory,
      dataDirectory: this.directory,
      facts: this.facts,
    });
  }
  /** Experiment-local storage, also used by SDK extensions and inspection tools. */
  async experimentIds(): Promise<string[]> {
    return this.facts.experimentIds
      ? this.facts.experimentIds()
      : (await this.list()).map((record) => string(record.id, 'experiment ID'));
  }
  records(id: string): ScopedStore {
    return scopeFacts(this.facts, safeId(id));
  }
  /** Bind storage before invoking an operation, including standalone Agents and cleanup. */
  experimentContext(id: string, base = this.context): RuntimeContext {
    const artifacts = this.artifactsFor(id);
    return base.extend({
      experimentId: id,
      rootDirectory: this.rootDirectory,
      dataDirectory: this.directory,
      facts: this.records(id),
      artifacts,
      workspaces:
        this.options.workspacesFor?.(id, artifacts) ??
        new FileWorkspaces(join(this.directory, 'workspaces'), artifacts),
    });
  }
  async history(id: string, after = 0, limit = 250): Promise<HistoryPage> {
    const files = scopeFacts(this.facts, safeId(id));
    if (!files.index)
      throw new Error('History requires experiment file storage');
    const index = await files.index();
    if (!index.head.committedSeq)
      throw Object.assign(new Error('Experiment not found'), {
        code: 'ENOENT',
      });
    return index.changes(after, limit);
  }
  async cancel(id: string): Promise<void> {
    safeId(id);
    const gate = await acquireResourceGate(this.directory);
    try {
      if (!(await isWatchdogActive(this.directory, id))) {
        const record = await this.get(id);
        if (record.status !== 'running')
          throw new Error('Experiment is not running');
      }
      await this.facts.write('controls', id, {
        cancel: true,
        requestedAt: new Date().toISOString(),
      });
      for (const session of this.sessions.values())
        if (session.id === id)
          session.controller.abort(new Error('Experiment cancelled'));
    } finally {
      await gate.release();
    }
  }
  /** SDK and CLI list full records. Dashboard summaries have their own catalog. */
  async list(): Promise<JsonObject[]> {
    const rows = await this.facts.list('experiments');
    if (!(this.facts instanceof ExperimentStore)) return rows;
    const records: JsonObject[] = [];
    for (const row of rows) records.push(await this.get(string(row.id)));
    return records;
  }
  async get(
    id: string,
    options: { checkpoint?: boolean } = {},
  ): Promise<JsonObject> {
    const record = await this.facts.read('experiments', id);
    if (
      !options.checkpoint ||
      record.status === 'succeeded' ||
      record.status === 'degraded' ||
      record.partialOutput !== undefined
    )
      return record;
    const snapshot = await new PolicyCheckpoints(
      scopeFacts(this.facts, id),
      id,
    ).restoreOrdered();
    if (!snapshot) return record;
    const locked = await this.facts.read('definitions', id);
    assertDefinitionLock(locked);
    if (object(locked.policy).partial_output === undefined) return record;
    const policy = new Policy(locked.policy, {
      sourcePath: string(locked.policySourcePath),
      contracts: this.options.registry,
    });
    const settings = object(object(locked.recipe).policy);
    const retry = object(locked.retry ?? {});
    const saved =
      retry.recovery === undefined ? undefined : object(retry.recovery);
    const partial = partialPolicyOutput(
      policy,
      {
        input: object(settings.input),
        config: object(settings.config),
        application: policyApplication(locked, object(record.application)),
      },
      snapshot,
      saved && {
        identity: string(saved.identity),
        initialState: object(saved.initialState),
      },
      locked.reflection
        ? await projectionTransitions(this.records(id), id)
        : [],
    );
    return partial === undefined
      ? record
      : { ...record, partialOutput: partial };
  }
  async exportPlugin(
    revision: string,
    binding: string,
    directory: string,
  ): Promise<JsonObject> {
    const manifest = await portableRevision(
      this.facts,
      this.artifactsFor.bind(this),
      revision,
    );
    const entry = object(
      object(manifest.plugins ?? {})[binding],
      'Committed plugin ' + binding,
    );
    const payload = object(object(manifest.packages)[string(entry.package)]);
    const { writePluginPackage } = await import(
      '../evolution/portable-plugin.js'
    );
    await writePluginPackage(resolve(directory), payload);
    return {
      directory: resolve(directory),
      binding,
      revision,
      digest: digest(payload),
    };
  }
  /** Export only the portable part of a committed revision into a fresh directory. */
  async exportStrategy(
    revision: string,
    directory: string,
  ): Promise<JsonObject> {
    const manifest = await portableRevision(
      this.facts,
      this.artifactsFor,
      revision,
    );
    return exportStrategy(manifest, directory);
  }
  /** Saved snapshots remain inspectable independently of an experiment's lifetime. */
  snapshots(kind: RuntimeEvolutionKind): ReturnType<typeof openSnapshots> {
    return openSnapshots(kind, this);
  }

  private async execute(
    recipePath: string,
    options: AttemptOptions,
    session: RunSession,
    nativeInputs: NativeInputs,
  ): Promise<JsonObject> {
    const continuing = options.resume === true;
    const attempt = options[workerAttempt];
    const { controller } = session;
    const gate = options.gate ?? (await acquireResourceGate(this.directory));
    let recipe!: Recipe;
    let id: string;
    let releaseLock: () => Promise<void>;
    const loadRecipe = (declaration: JsonObject) =>
      Recipe.fromJSON(declaration, this.options.registry, {
        sourcePath: recipePath,
        rootDirectory: this.rootDirectory,
        runtimeDirectory: this.directory,
        nativeInputs,
      });
    try {
      if (continuing || attempt) {
        if (!options.id) throw new Error('Resume requires an experiment id');
        id = safeId(options.id);
      } else {
        recipe = await loadRecipe(
          options.declaration ?? (await readYaml(recipePath)),
        );
        publishLogRedactor(options, recipe);
        id = safeId(options.id ?? `${recipe.id}-${randomUUID().slice(0, 8)}`);
      }
      if (!this.records(id).commitAttempt)
        throw new Error(
          'Executing calls requires an atomic commitAttempt store',
        );
      logger.debug('Resolved experiment {experimentId}', { experimentId: id });
      if (!attempt && (await isWatchdogActive(this.directory, id)))
        throw new Error('Experiment execution is active');
      releaseLock = await acquireExecutionLock(
        this.directory,
        id,
        gate,
        controller,
      );
      session.id = id;
    } finally {
      await gate.release();
    }
    if (attempt) {
      try {
        const signal = options.signal
          ? AbortSignal.any([options.signal, controller.signal])
          : controller.signal;
        const declaration = await attempt.prepare(signal);
        options = { ...options, declaration };
        if (!continuing) recipe = await loadRecipe(declaration);
      } catch (error) {
        await releaseLock();
        throw error;
      }
    }
    const execute = () =>
      this.executeExperiment(
        recipePath,
        options,
        { id, continuing, recipe },
        nativeInputs,
        controller,
        releaseLock,
      );
    return getConfig()?.contextLocalStorage
      ? withContext({ experimentId: id }, execute)
      : execute();
  }

  private async executeExperiment(
    recipePath: string,
    options: AttemptOptions,
    identity: { id: string; continuing: boolean; recipe: Recipe },
    nativeInputs: NativeInputs,
    controller: AbortController,
    releaseLock: () => Promise<void>,
  ): Promise<JsonObject> {
    const { id } = identity;
    let continuing = identity.continuing;
    const retrySignal = options.signal
      ? AbortSignal.any([controller.signal, options.signal])
      : controller.signal;
    const facts = this.records(id);
    let execution: RuntimeContext;
    const records = new ExperimentRecords(id, facts);
    let official: OfficialEvaluation | undefined;
    const attempt = options[workerAttempt];
    const onReusedCalls = continuing ? options.onReusedCalls : undefined;
    const reported = new Set<string>();
    const reportReused = onReusedCalls
      ? (receipts: JsonObject[]): void => {
          const unreported = receipts.filter(({ callId }) => {
            if (typeof callId !== 'string' || reported.has(callId))
              return false;
            reported.add(callId);
            return true;
          });
          if (receipts.length && !unreported.length) return;
          try {
            onReusedCalls(structuredClone(unreported));
          } catch {
            // Displaying recovered calls is independent of Policy recovery.
          }
        }
      : undefined;
    let { recipe } = identity;
    let resourceOrigins: Record<string, Record<string, string>> = {};
    const stopping = new AbortController();
    let failureCause: unknown;
    let failedCall: { callId: string; attemptId: string } | undefined;
    // Validate persisted identity under the lock before changing experiment facts.
    let resumedRecord: JsonObject | undefined;
    let definition: JsonObject | undefined;
    let recovery: PolicyRecovery | undefined;
    let retryCalls: ReadonlyMap<string, JsonObject> | undefined;
    const repairs = new Map<string, JsonObject>();
    let retryRef: string | undefined;
    let restore: JsonObject | undefined;
    const checkpoints = new PolicyCheckpoints(facts, id);
    const resources = join(this.directory, 'experiments', id, 'resources');
    try {
      execution = this.experimentContext(id, options.context);
      if (continuing) {
        resumedRecord = readExperimentRecord(await this.get(id));
        if (resumedRecord.id !== id)
          throw new Error('Experiment identity mismatch');
        retrySignal.throwIfAborted();
        if (
          resumedRecord.initializationPending === true &&
          (resumedRecord.status === 'failed' ||
            resumedRecord.status === 'cancelled') &&
          !(await optionalFact(facts, 'definitions', id))
        ) {
          recipe = await Recipe.fromJSON(
            options.declaration ?? (await readYaml(recipePath)),
            this.options.registry,
            {
              sourcePath: recipePath,
              rootDirectory: this.rootDirectory,
              runtimeDirectory: this.directory,
              nativeInputs,
            },
          );
          publishLogRedactor(options, recipe);
          continuing = false;
        }
      }
      if (continuing && resumedRecord) {
        const locked = await records.definition();
        assertDefinitionLock(locked);
        if (
          resumedRecord.status === 'succeeded' ||
          resumedRecord.status === 'degraded'
        ) {
          publishLogRedactor(options, locked);
          await assertCleanupResolved(facts, id);
          controller.signal.throwIfAborted();
          options.signal?.throwIfAborted();
          await releaseLock();
          logger.info('{experimentId} already {status}', {
            stage: 'Skipped',
            experimentId: id,
            status: resumedRecord.status,
          });
          return resumedRecord;
        }
        const readPolicy = (source = locked) =>
          new Policy(source.policy, {
            sourcePath: string(source.policySourcePath),
            contracts: recipe.localRegistry ?? this.options.registry,
          });
        await restoreInstallation(locked, execution.artifacts, resources);
        nativeInputs.previous = locked;
        const priorRetry = object(locked.retry ?? {});
        const oldPolicyInputs = (source: JsonObject) => {
          const policy = object(object(source.recipe).policy);
          return {
            config: object(policy.config),
            input: object(policy.input),
            application: policyApplication(
              source,
              object(resumedRecord!.application),
            ),
          };
        };
        if (priorRetry.recovery !== undefined) {
          const saved = object(priorRetry.recovery);
          recovery = {
            identity: string(saved.identity),
            initialState: object(saved.initialState),
          };
        }
        const proposed = options.declaration ?? (await readYaml(recipePath));
        const lockedProgram =
          object(locked.policy).typescript !== undefined
            ? new Policy(locked.policy, {
                sourcePath: string(locked.policySourcePath),
                contracts: this.options.registry,
              })
            : undefined;
        if (locked.trust) {
          const priorBudget = object(object(locked.recipe).budget ?? {});
          const requestedBudget = object(object(proposed).budget ?? {});
          for (const [metric, limit] of Object.entries(priorBudget)) {
            const current = requestedBudget[metric];
            if (
              typeof limit === 'number' &&
              (typeof current !== 'number' || current > limit)
            )
              throw new Error(
                'Retry exceeds locked experiment budget ' + metric,
              );
          }
        }
        const runtimeLock = savedRuntime(locked);
        recipe = await Recipe.fromJSON(proposed, this.options.registry, {
          policy: lockedProgram,
          sourcePath: recipePath,
          lockedTrust: object(locked.trust ?? {}),
          rootDirectory: this.rootDirectory,
          runtimeDirectory: this.directory,
          nativeInputs,
          ...(runtimeLock && { runtimeLock }),
          ...lockedEvolution(locked),
          ...(locked.strategyOrigin
            ? {
                lockedStrategy: {
                  request: string(object(locked.strategyOrigin).request),
                  manifest: object(
                    await execution.artifacts.readJson(
                      string(object(locked.strategyOrigin).manifestRef),
                    ),
                  ),
                },
              }
            : {}),
        });
        publishLogRedactor(options, recipe);
        if (digest(locked.trust ?? null) !== digest(recipe.trust ?? null))
          throw new Error(
            'Retry cannot change the locked experiment trust boundary',
          );
        if (
          digest(recipe.delivery ?? null) !==
          digest(object(locked.recipe).delivery ?? null)
        )
          throw new Error(
            'Retry cannot change the locked Recipe delivery requirement',
          );
        if (!locked.strategyOrigin && recipe.strategySource)
          throw new Error('Retry cannot introduce a Policy strategy source');
        assertRetryShape(locked, recipe.policy);
        if (
          recipe.reflection?.strategy &&
          digest(locked.policy) !== digest(recipe.policy.toJSON())
        )
          throw new Error(
            'Retry requires the original Policy declaration for online strategy revisions',
          );
        retryCalls = await readRetryCalls(facts, id);
        restore = await checkpoints.restore(
          !!recipe.reflection &&
            digest(locked.policy) === digest(recipe.policy.toJSON()),
        );
        if (restore) {
          if (recovery) readPolicyCheckpoint(restore, recovery.identity);
          else
            recovery = recoverPolicy(
              readPolicy(),
              oldPolicyInputs(locked),
              restore,
            );
        }
        retryRef = 'retry-' + randomUUID();
        const archiveId = definitionArchiveId(id, locked);
        definition = await lockDefinition(
          recipe,
          recipe.localRegistry ?? this.options.registry,
          execution.artifacts,
          resources,
          {
            ref: retryRef,
            previousDefinition: archiveId,
            ...(recovery ? { recovery: { ...recovery } } : {}),
          },
          locked,
          retrySignal,
          nativeInputs.metadata,
        );
        if (recipe.policy.isTypescript) {
          const before = object(locked.recipe),
            after = object(definition.recipe);
          for (const k of [
            'policy',
            'bindings',
            'application',
            'policyExecution',
          ])
            if (digest(before[k]) !== digest(after[k]))
              throw new Error('TS Policy retry cannot change ' + k);
        }
        if (
          (recipe.reflection?.strategy || recipe.policy.isTypescript) &&
          digest(locked.bindingVersions) !== digest(definition.bindingVersions)
        )
          throw new Error(
            'Retry cannot replace bindings underneath an online Policy revision',
          );
        retrySignal.throwIfAborted();
        if (restore && locked.policyApplicationConfig === true)
          assertRetryApplicationState(
            readPolicy(),
            oldPolicyInputs(locked),
            policyApplication(definition, object(resumedRecord.application)),
          );
        recipe = await Recipe.fromJSON(
          definition.recipe,
          recipe.localRegistry ?? this.options.registry,
          {
            sourcePath: recipe.sourcePath,
            policy: recipe.policy,
            packageInputs: recipe.trust?.packageInputs,
            localRegistry: recipe.localRegistry,
            ...lockedEvolution(definition),
          },
        );
        retrySignal.throwIfAborted();
        await archiveUnresolvedCleanup(facts, id, archiveId);
        await records.lockDefinition(definition, {
          ref: archiveId,
          value: locked,
        });
        resourceOrigins = readResourceOrigins(definition);
      } else {
        await assertCleanupResolved(facts, id);
        if (!resumedRecord) await records.assertNew();
        else retrySignal.throwIfAborted();
      }
    } catch (error) {
      await releaseLock();
      throw error;
    }
    const { artifacts } = execution;
    attempt?.business();
    // Supervised workers receive session cancellation over IPC, including between retries.
    const cancellationPoll = attempt
      ? undefined
      : setInterval(() => {
          void facts
            .read('controls', id)
            .then((v) => {
              if (v.cancel === true)
                controller.abort(new Error('Experiment cancelled'));
            })
            .catch(() => {});
        }, 500);
    cancellationPoll?.unref();
    const started = Date.now();
    logger.info('{experimentId} (policy {policyId})', {
      stage: 'Preparing',
      experimentId: id,
      policyId: recipe.policy.id,
      resumed: continuing,
    });
    let experimentStartedAt = new Date(started).toISOString();
    const elapsedWallMs = recipe.budget.elapsedWallMs;
    let wallDeadline =
      elapsedWallMs === undefined || continuing
        ? undefined
        : AbortSignal.timeout(elapsedWallMs);
    let signal = AbortSignal.any([
      controller.signal,
      stopping.signal,
      ...(wallDeadline ? [wallDeadline] : []),
      ...(options.signal ? [options.signal] : []),
    ]);
    const watchdogDispatch = attempt?.dispatch;
    const dispatch: BusinessDispatch | undefined = watchdogDispatch && {
      run: (operation) => watchdogDispatch.run(operation, signal),
      wait: () => watchdogDispatch.check(signal),
    };
    const registrations = new Map<string, () => void>();
    const budget = new BudgetLedger(records, recipe.budget, (error) => {
      failedCall = undefined;
      failureCause = error;
      stopping.abort(error);
    });
    let initial: JsonObject = {};
    const saveRunning = () =>
      records.saveExperiment({
        id,
        recipeId: recipe.id,
        recipePath: recipe.sourcePath,
        recipe: recipe.toJSON(),
        reflectionEnabled: !!recipe.reflection,
        status: 'running',
        ...(runtimeEvolutionKinds.some((kind) => recipe[kind])
          ? { evolution: evolutionSummary(recipe, activeEvolution) }
          : {}),
        startedAt: experimentStartedAt,
        application: initial,
      });
    const readPartialOutput = async (): Promise<JsonValue | undefined> => {
      try {
        const snapshot = await checkpoints.restoreOrdered();
        if (snapshot)
          return partialPolicyOutput(
            recipe.policy,
            {
              input: recipe.policyInput,
              config: recipe.policyConfig,
              application: policyApplication(definition, initial),
            },
            snapshot,
            recovery,
            recipe.reflection ? await projectionTransitions(facts, id) : [],
          );
      } catch (error) {
        diagnose('rsi/partial-policy-output', error);
      }
      return undefined;
    };
    let activeEvolution: RuntimeEvolutionActivation | undefined;
    // Definition locking can fail before the call executor is assembled.
    let activeCalls: CallExecutor | undefined;
    let activeCoordinator: RuntimeEvolutionCoordinator | undefined;
    const cleanupMs = recipe.budget.cleanupReserveMs;
    let acceptingBusiness = true;
    let terminalSaveAttempted = false;
    let terminal: ExperimentFinishedEvent['status'] | undefined;
    const assertBusiness = (): void => {
      if (!acceptingBusiness)
        throw new Error('Experiment no longer accepts business calls');
    };
    const diagnostics = new Set<Promise<void>>();
    const businessTasks = new Set<Promise<unknown>>();
    const businessWait = <T>(
      job: Promise<T>,
      waitSignal = signal,
    ): Promise<T> => {
      businessTasks.add(job);
      void job.finally(() => businessTasks.delete(job)).catch(() => {});
      return waitForExecution(job, waitSignal);
    };
    const diagnose = (
      eventName: string,
      error: unknown,
      details: JsonObject = {},
    ): void => {
      logger.debug('Event {eventName} raised a diagnostic', {
        experimentId: id,
        eventName,
        ...details,
        error,
      });
      const job = facts.write('event-diagnostics', `${id}-${randomUUID()}`, {
        experimentId: id,
        eventName,
        ...details,
        error: records.describeError(error),
      });
      diagnostics.add(job);
      void job.finally(() => diagnostics.delete(job)).catch(() => {});
    };
    const registry =
      recipe.localRegistry ??
      (recipe.security.pluginRuntime
        ? this.options.registry.experimentView()
        : this.options.registry);
    const environment = new ExperimentExecution({
      base: execution,
      records,
      registry,
      budget,
      get signal() {
        return signal;
      },
      runDetached:
        watchdogDispatch && ((notify) => watchdogDispatch.independent(notify)),
      diagnose,
    });
    const { events, instances, context } = environment;
    attempt?.dispatch.subscribe(events, attempt.terminal);
    const cleanup = new CleanupLifecycle(
      id,
      cleanupMs,
      facts,
      events,
      instances,
      async () => {
        for (const release of registrations.values()) release();
        registrations.clear();
        try {
          if (registry !== this.options.registry) await registry.dispose();
        } finally {
          await releaseLock();
        }
      },
    );
    this.cleanups.set(id, cleanup);
    const drain = async (closeWhenIdle = false): Promise<void> => {
      do {
        await Promise.all([
          events.idle(),
          activeCalls?.idle(),
          Promise.allSettled([...businessTasks]),
        ]);
      } while (events.pending || activeCalls?.pending || businessTasks.size);
      if (closeWhenIdle) closeBusiness();
    };
    const closeBusiness = (): void => {
      acceptingBusiness = false;
      activeCalls?.close();
    };
    try {
      if (continuing) {
        const previous = resumedRecord!;
        initial = object(previous.application);
        experimentStartedAt =
          typeof previous.startedAt === 'string'
            ? previous.startedAt
            : experimentStartedAt;
        try {
          budget.restore(await records.usage());
        } catch (error) {
          if (
            !(
              error instanceof Error &&
              'code' in error &&
              error.code === 'ENOENT'
            ) ||
            Object.keys(object(previous.usage ?? {})).length !== 0
          )
            throw error;
        }
        if (elapsedWallMs !== undefined) {
          const elapsed = Date.now() - Date.parse(experimentStartedAt);
          if (!Number.isFinite(elapsed))
            throw new Error('Invalid persisted experiment start time');
          const remaining = elapsedWallMs - Math.max(0, elapsed);
          if (remaining <= 0)
            throw new ExperimentBudgetExceeded('elapsedWallMs');
          wallDeadline = AbortSignal.timeout(remaining);
          signal = AbortSignal.any([signal, wallDeadline]);
        }
        if (!attempt)
          await facts.write('controls', id, {
            cancel: false,
            clearedAt: new Date().toISOString(),
          });
      }
      if (!continuing) {
        const locked = await lockDefinition(
          recipe,
          recipe.localRegistry ?? this.options.registry,
          artifacts,
          resources,
          undefined,
          undefined,
          signal,
          nativeInputs.metadata,
        );
        definition = locked;
        await records.lockDefinition(locked);
        // Make initialization recoverable if the worker dies before returning a candidate.
        await saveRunning();
        resourceOrigins = readResourceOrigins(locked);
        recipe = await Recipe.fromJSON(locked.recipe, registry, {
          sourcePath: string(locked.recipeSourcePath),
          packageInputs: recipe.trust?.packageInputs,
          policy: recipe.policy,
          localRegistry: recipe.localRegistry,
          ...lockedEvolution(locked),
        });
      }
      if (recipe.security.pluginRuntime)
        await verifyBackend(
          recipe.security.pluginRuntime.execution,
          controller.signal,
          recipe.trust?.isolation,
        );
      const limits = recipe.security.pluginRuntime;
      const protocol = recipe.security.evaluationProtocol;
      const grader = protocol?.evaluator;
      const permittedTraining =
        protocol?.splits.train ?? trainingTasks(recipe.policyConfig.dataset);
      const policy = recipe.policy;
      const bindings = experimentBindings(recipe);
      const { reflection, memory } = recipe;
      const sessionStore = new SessionStore(this.directory, id);
      const policySessions = new PolicySessions(
        memory
          ? (group, command, slot) =>
              sessionStore.control(facts, group, command, slot)
          : undefined,
      );
      const controlAgent =
        limits && reflection && typeof reflection.config.agentRef === 'string'
          ? reflection.config.agentRef
          : undefined;
      if (
        controlAgent &&
        bindings[controlAgent] &&
        reflection?.plugins?.bindings?.[controlAgent]
      )
        bindings._pinnedAgent = structuredClone(bindings[controlAgent]);
      const activation = new RuntimeEvolutionActivation({
        id,
        bindings,
        facts,
        registry,
        instances,
        cleanup,
        event: events.event,
        diagnose,
        bindingVersions: definition && object(definition.bindingVersions),
      });
      activeEvolution = activation;
      // Calls and the evolution windows that consume them must agree on order.
      // A backwards wall-clock adjustment must not hide a completed call from
      // its own boundary. Keep this clock local to this execution.
      let epoch = Date.now();
      let anchor = performance.now();
      const evidenceTime = () => {
        const tick = performance.now();
        const wall = Date.now();
        const projected = epoch + Math.floor(tick - anchor);
        if (wall <= projected) return projected;
        epoch = wall;
        anchor = tick;
        return wall;
      };
      const sources =
        memory ||
        reflection ||
        limits ||
        Object.values(bindings).some((b) => b.plugin === 'verifier.harness')
          ? new Map<string, CallSources>()
          : undefined;
      const {
        calls,
        experimentFacts,
        isAgentBinding,
        invokeBinding: dispatchBinding,
      } = environment.bind({
        evidenceTime,
        bindings: activation.bindings,
        adaptive: {
          policyRejections: policy.isTypescript,
          sessionId: () => policySessions.current,
          trainingScope: { protocol, training: permittedTraining },
          sources,
          repairs,
          ...(protocol ? { protocolDigest: digest(protocol) } : {}),
          ...(reflection || policy.isTypescript
            ? { policyRevision: () => activation.reflectionRevisionRef }
            : {}),
          ...(reflection
            ? {
                grantedFields: (name) => grantedFields(reflection, name),
              }
            : {}),

          context: (name, callId, parent) => {
            const scoped = context(name, callId, parent);
            if (name === '_application') return applicationScope(scoped);
            if (!limits || (name.startsWith('_') && name !== '_memory'))
              return scoped;
            const selected = activation.bindings[name];
            if (!selected) return scoped;
            const dynamic = selected.plugin.startsWith('generated.');
            const grant =
              limits.bindings?.[name === '_memory' ? 'memory' : name] ??
              (dynamic &&
              (!recipe.bindings[name] ||
                recipe.trust?.packageInputs?.[name]?.added)
                ? limits.added
                : undefined);
            return callScope(
              scoped,
              name,
              grant ?? (dynamic ? { services: [], invoke: [] } : undefined),
              registry.get(selected.plugin).capabilities,
              permittedTraining,
            );
          },
          binding: (name) =>
            name === '_application'
              ? recipe.application.toJSON()
              : name === officialBinding
                ? grader
                : activation.bindings[name],
        },
        application: recipe.application.toJSON(),
        ...prepareEvolutionAgents(
          recipe,
          events,
          () => root,
          (path) => {
            const prefix = sources?.get(path);
            const paths = new Set(prefix?.policySources);
            let base = prefix?.policySourceBase;
            while (base) {
              const values = sources?.get(base);
              for (const key of values?.policySources ?? []) paths.add(key);
              base = values?.policySourceBase;
            }
            return {
              current: policySessions.current,
              path,
              sources: [...paths],
              branches: prefix?.memoryBranches,
            };
          },
        ),
        dispatch,
        deadline:
          elapsedWallMs === undefined
            ? undefined
            : Date.parse(experimentStartedAt) + elapsedWallMs,
        get cleanup() {
          return cleanup.signal;
        },
        revisionRefs: activation.revisionRefs,
        retryCalls,
        retryRef,
        onReusedCall: reportReused && ((call) => reportReused([call])),
        assertBusiness,
        onFailure: (error, caller, receipt) => {
          if (!caller.scope && !signal.aborted) {
            failedCall = receipt;
            failureCause = error;
            stopping.abort(error);
          }
        },
      });
      activeCalls = calls;
      const invokeBinding = async (
        binding: string,
        input: JsonValue,
        caller: RuntimeContext,
        path?: string,
      ): Promise<JsonValue> => {
        if (binding === officialBinding)
          throw new Error('Official evaluation is Runtime owned');
        if (official) {
          const selected = activation.bindings[binding];
          if (selected) {
            const projection = official.project(
              registry.get(selected.plugin).contract.id,
              input,
            );
            if (projection) return projection;
          }
        }
        const result = await dispatchBinding(binding, input, caller, path);
        if (official && caller.callId === 'root') await official.settle();
        return result;
      };
      // One parent attempt may use the same target repeatedly or concurrently.
      // Keep the first lease ID stable for existing receipts.
      const instanceUses = new Map<string, number>();
      const baseServices = environment.services;
      const admit = <T>(work: () => Promise<T>): Promise<T> =>
        dispatch ? dispatch.run(work) : work();
      const services: RuntimeContext = baseServices.extend({
        async readCandidate(this: RuntimeContext, ref) {
          requireService(this, 'readCandidate');
          return experimentFacts.readCandidate(ref, this);
        },
        async readMeasurement(this: RuntimeContext, ref) {
          if (requireService(this, 'readMeasurement'))
            await assertTraining(this, ref, protocol);
          const value = await experimentFacts.readMeasurement(ref, this);
          if (
            protocol &&
            value.evaluator.pluginId === protocol.evaluator.plugin &&
            this.bindingId !== '_root'
          )
            throw new Error('Denied official measurement access');
          return value;
        },
        async recordCandidate(this: RuntimeContext, artifactRef, parentRef) {
          const ctx = this;
          assertBusiness();
          requireService(ctx, 'proposeCandidate');
          const ref = await experimentFacts.recordCandidate(
            artifactRef,
            parentRef,
            ctx,
          );
          await official?.submit(ref);
          try {
            services.event.emit('rsi/candidate-recorded', {
              experimentId: id,
              callId: ctx.callId,
              bindingId: ctx.bindingId,
              candidateRef: ref,
              parentRef,
            });
          } catch (error) {
            diagnose('rsi/candidate-recorded', error);
          }
          return ref;
        },
        async recordMeasurement(this: RuntimeContext, measurement) {
          const ctx = this;
          assertBusiness();
          requireService(ctx, 'recordMeasurement');
          const ref = await experimentFacts.recordMeasurement(measurement, ctx);
          try {
            services.event.emit('rsi/measurement-recorded', {
              experimentId: id,
              callId: ctx.callId,
              bindingId: ctx.bindingId,
              measurementRef: ref,
            });
          } catch (error) {
            diagnose('rsi/measurement-recorded', error);
          }
          return ref;
        },
        async applicationMetadata(this: RuntimeContext) {
          const ctx = this;
          requireService(ctx, 'applicationMetadata');
          if (ctx.experimentId !== id)
            throw new Error(
              'Application metadata belongs to another experiment',
            );
          return {
            target: initial.target ?? null,
            capabilities: initial.capabilities ?? [],
            initialCandidateRef: initial.initialCandidateRef ?? null,
          };
        },
        async application(this: RuntimeContext, input) {
          if (
            requireService(this, 'proposeCandidate') &&
            !['commit', 'validate'].includes(String(input.action))
          )
            throw new Error('Denied Application action');
          return object(
            await admit(() => calls.invoke('_application', input, this)),
          );
        },
        async invoke(this: RuntimeContext, binding, input) {
          requireService(
            this,
            isAgentBinding(binding) ? 'invokeAgent' : 'invoke',
            binding,
          );
          if (isEvolutionBinding(binding))
            throw new Error(
              'Runtime evolution modules require a Policy trigger',
            );
          return admit(() => invokeBinding(binding, input, this));
        },
        invokeAgent(this: RuntimeContext, ref, input, options) {
          requireService(this, 'invokeAgent', ref);
          if (
            this.bindingId === '_reflection' &&
            ref === controlAgent &&
            bindings._pinnedAgent
          )
            ref = '_pinnedAgent';
          return baseServices.invokeAgent.call(this, ref, input, options);
        },
        async readEvidence(this: RuntimeContext, refs, options) {
          const grant = requireService(this, 'readEvidence');
          if (grant) {
            if (!grant.evidence || grant.evidence !== options?.view)
              throw new Error('Denied evidence view');
            for (const ref of refs) await assertTraining(this, ref, protocol);
          } else if (protocol)
            for (const ref of refs)
              if (ref.startsWith('measurement-'))
                await this.readMeasurement(ref);
          return experimentFacts.readEvidence(refs, options, this);
        },
        async withInstance(
          this: RuntimeContext,
          candidateRef,
          capability,
          use,
        ) {
          const ctx = this;
          requireService(ctx, 'withInstance');
          return admit(async () => {
            const key = digest({
              callId: ctx.idempotencyKey,
              candidateRef,
              capability,
            });
            const ordinal = instanceUses.get(key) ?? 0;
            instanceUses.set(key, ordinal + 1);
            const instanceId =
              'instance-' +
              (ordinal === 0 ? key : digest({ key, ordinal })).slice(0, 32);
            let releaseRequired = false;
            let error: unknown;
            try {
              const acquire = object(
                await calls.invoke(
                  '_application',
                  { action: 'acquire', candidateRef, capability, instanceId },
                  ctx,
                  'acquire',
                  {
                    onDispatch: () => {
                      releaseRequired = true;
                    },
                  },
                ),
              );
              ctx.signal.throwIfAborted();
              return await use(object(acquire.execution));
            } catch (caught) {
              error = caught;
              throw caught;
            } finally {
              if (!releaseRequired) {
                budget.cancelRelease(instanceId);
              } else {
                const cleanupContext = ctx.extend({ signal: ctx.cleanup });
                try {
                  await calls.invoke(
                    '_application',
                    { action: 'release', instanceId },
                    cleanupContext,
                    'release',
                  );
                } catch (cleanupError) {
                  await cleanup.externalFailure(cleanupError, instanceId);
                  throw error === undefined
                    ? cleanupError
                    : Object.assign(
                        new AggregateError(
                          [error, cleanupError],
                          'Instance cleanup was not confirmed',
                        ),
                        { status: 'unknown' },
                      );
                }
              }
            }
          });
        },
      });
      environment.services = services;
      for (const b of [
        recipe.application.toJSON(),
        ...Object.values(bindings),
      ]) {
        if (!registrations.has(b.plugin))
          if (!b.plugin.startsWith('generated.'))
            registrations.set(b.plugin, this.options.registry.retain(b.plugin));
      }
      const root = context('_root', 'root');
      if (protocol && recipe.trust) {
        official = new OfficialEvaluation({
          lock: recipe.trust.digest,
          protocol,
          records,
          artifacts,
          invoke: async (input, path) => {
            if (
              (await graderDigest(protocol, this.options.registry)) !==
              recipe.trust?.graderResources
            )
              throw new Error(
                'Official evaluator or scoring resources changed',
              );
            const result = await calls.invoke(
              officialBinding,
              input,
              root,
              path,
            );
            if (
              (await graderDigest(protocol, this.options.registry)) !==
              recipe.trust?.graderResources
            )
              throw new Error(
                'Official evaluator or scoring resources changed during dispatch',
              );
            return result;
          },
        });
        await official.restore();
      }
      const requirement = recipe.delivery;
      const checkDelivery = requirement
        ? (output: JsonValue) =>
            verifyFinalMeasurement(requirement, output, root)
        : undefined;
      const evolution = new RuntimeEvolutionCoordinator({
        ...(recipe.trust &&
        recipe.security.pluginRuntime &&
        recipe.security.evolutionScope &&
        reflection?.plugins
          ? {
              installPlugins: installer(
                registry,
                root,
                recipe.security.pluginRuntime,
                protocol,
              ),
              plugins: {
                grants: recipe.trust.grants,
                reservedIds: this.options.registry.catalog().plugins,
                source: async (id: string) => {
                  const { resolvePluginSource } = await import(
                    '../loaders/plugin-sources.js'
                  );
                  return resolvePluginSource(
                    id,
                    this.options.registry.identity(id),
                    (
                      recipe.security.pluginRuntime?.sourceDirectories ?? []
                    ).map((dir) => resolve(dirname(recipe.sourcePath), dir)),
                  );
                },
                scope: recipe.security.evolutionScope,
                runtime: recipe.security.pluginRuntime,
                known: (id: string) => this.options.registry.findContract(id),
              },
            }
          : {}),
        checkDelivery:
          official && requirement
            ? async (output) => official!.checkProjection(output, requirement)
            : checkDelivery,
        dataset: recipe.evidenceDataset,
        evidenceTime,
        context: root,
        diagnose,
        summaryEvidence:
          this.options.registry.context.get('rsiSummaryEvidence'),
        directory: this.directory,
        dispatch,
        recipe,
        activation,
        attempt: retryRef,
        sourceResources: resourceOrigins,
        bindingSchemas: policy.bindingSchemas,
        checkpoints,
        getDefinition: (name) => registry.get(name),
        callId: (binding, input, path) => {
          const prior = retryCalls?.get(path);
          return typeof prior?.callId === 'string'
            ? prior.callId
            : callIdentity(id, binding, path, input);
        },
        invoke: cycleInvoker(root, (binding, input, caller, path) =>
          businessWait(
            calls.invoke(binding, input, caller, path),
            caller.signal,
          ),
        ),
      });
      activeCoordinator = evolution;
      await evolution.start(events, continuing);
      if (continuing) {
        const incident = (await readWatchdog(this.facts, id)).at(-1);
        if (
          incident?.decision === 'request-repair' &&
          incident.outcome === 'resuming'
        ) {
          const callId = string(incident.repairCallId);
          const failed = await facts.read('calls', callId);
          if (failed.status !== 'succeeded') {
            const outcome = await evolution.repair(
              incident,
              failed,
              recipe.trust?.digest ?? '',
              recipe.watchdog && recipe.watchdog.mode,
            );
            if (outcome.status === 'blocked')
              throw new Error(
                'Plugin repair blocked. ' + string(outcome.reason),
              );
            repairs.set(callId, outcome);
          }
        }
        if (limits)
          for (const row of await facts.list('plugin-repairs'))
            if (
              row.experimentId === id &&
              row.trust === recipe.trust?.digest &&
              row.revision === activation.reflectionRevisionRef &&
              typeof row.callId === 'string'
            )
              repairs.set(row.callId, row);
      }
      const experimentInfo = {
        experimentId: id,
        recipeId: recipe.id,
        policyId: policy.id,
        resumed: continuing,
      };
      await businessWait(
        services.event.serial('rsi/before-experiment', experimentInfo),
      );
      signal.throwIfAborted();
      if (reportReused)
        reportReused(
          checkpointedCalls(
            retryCalls,
            restore,
            typeof initial.initialCandidateRef === 'string',
          ),
        );
      if (!continuing || typeof initial.initialCandidateRef !== 'string') {
        const initialize = () =>
          calls.invoke(
            '_application',
            { action: 'initialize' },
            context('_root', 'root'),
            'initialize',
          );
        initial = object(await businessWait(admit(initialize)));
      }
      await saveRunning();
      if (official) {
        await official.submit(string(initial.initialCandidateRef));
        await businessWait(official.settle());
      }
      try {
        services.event.emit('rsi/experiment-started', experimentInfo);
      } catch (error) {
        diagnose('rsi/experiment-started', error);
      }
      const result = await businessWait(
        executeControlledPolicy(policy, {
          sessions: policySessions,
          policyExecution: recipe.policyExecution,
          continuation: evolution.strategy?.progress,
          traceSources: sources
            ? (path, paths, base, branches) => {
                sources.set(path, {
                  policySources: paths,
                  ...(memory && branches ? { memoryBranches: branches } : {}),
                  ...(base ? { policySourceBase: base } : {}),
                });
              }
            : undefined,
          dispatch,
          input: recipe.policyInput,
          config: recipe.policyConfig,
          application: policyApplication(definition, initial),
          context: root,
          restore,
          recovery,
          routing: {
            committedOutput(path, binding) {
              // Uncheckpointed Agent receipts require admission and request matching.
              if (
                policy.isTypescript ||
                official ||
                reflection ||
                isAgentBinding(binding)
              )
                return undefined;
              const call = retryCalls?.get(path);
              if (call?.status !== 'succeeded' || call.output === undefined)
                return undefined;
              reportReused?.([call]);
              return call.output;
            },
          },
          events: {
            info: {
              experimentId: id,
              policyScopeId: 'root',
              checkpointRef: id,
            },
            diagnose,
          },
          invoke: (binding, value, path) =>
            invokeBinding(binding, value, root, path),
          incrementalCheckpoint: checkpoints,
        }).then(
          async (output) => {
            if (official) output = await official.finish(output, requirement);
            await checkDelivery?.(output);
            return { status: 'succeeded' as const, output };
          },
          (error: unknown) => {
            if (official || !(error instanceof PolicyOutputUnavailableError))
              throw error;
            return {
              status: 'degraded' as const,
              outputUnavailableReason: error.message,
            };
          },
        ),
      );
      await cleanup.within(drain(true));
      signal.throwIfAborted();
      if (failureCause !== undefined) throw failureCause;
      await dispatch?.wait();
      await evolution.recordSessions('closed');
      closeBusiness();
      const complete: JsonObject = {
        ...(await this.get(id)),
        ...result,
        ...(official ? { official: official.summary } : {}),
        ...(requirement
          ? {
              finalMeasurement:
                result.status === 'succeeded' ? 'verified' : 'unmet',
            }
          : {}),
        evolution: evolutionSummary(recipe, activation),
        usage: budget.usage,
        durationMs: Date.now() - Date.parse(experimentStartedAt),
        finishedAt: new Date().toISOString(),
      };
      if (result.status === 'degraded' && policy.partialOutput) {
        const partial = await readPartialOutput();
        if (partial !== undefined) complete.partialOutput = partial;
      }
      if (
        result.status === 'succeeded' &&
        recipe.application.pluginId === 'application.harness'
      ) {
        try {
          const { saveHarnessResult } = await import('./export-harness.js');
          const saved = await saveHarnessResult(this, id, complete);
          if (saved)
            complete.result = {
              ...saved,
              harness: recipe.application.config.harness ?? null,
            };
        } catch (error) {
          // An export error must never discard an otherwise valid selection.
          const code = (error as NodeJS.ErrnoException).code;
          complete.result = {
            error:
              code === 'EEXIST'
                ? 'Result already exists. Existing files were preserved.'
                : 'Standalone export failed.',
            retry: 'arsi export-harness ' + id + ' <new-directory>',
          };
        }
      }
      await cleanup.markPending();
      terminalSaveAttempted = true;
      await records.saveExperiment(complete);
      terminal = result.status;
      return complete;
    } catch (error) {
      const wasCancelled = signal.aborted;
      const cause: unknown = wasCancelled ? signal.reason : error;
      const budgetMetric =
        cause instanceof ExperimentBudgetExceeded
          ? cause.metric
          : wallDeadline?.aborted && cause === wallDeadline.reason
            ? 'elapsedWallMs'
            : undefined;
      stopping.abort(error);
      try {
        await cleanup.within(drain(true));
      } catch (cleanupError) {
        closeBusiness();
        events.abort(undefined, cleanupError);
        await activeCalls?.unconfirmed();
        await cleanup.record(cleanupError);
      }
      closeBusiness();
      if (terminalSaveAttempted) throw error;
      await activeCoordinator?.recordSessions('incomplete');
      let previous: JsonObject = {
        id,
        recipeId: recipe.id,
        recipePath: recipe.sourcePath,
        startedAt: experimentStartedAt,
        recipe: recipe.toJSON(),
        reflectionEnabled: !!recipe.reflection,
        application: initial,
      };
      try {
        previous = await this.get(id);
      } catch (recordError) {
        logger.debug('Building terminal record from initialization data', {
          experimentId: id,
          error: recordError,
        });
      }
      const status =
        failureCause !== undefined || budgetMetric !== undefined
          ? 'failed'
          : wasCancelled
            ? 'cancelled'
            : 'failed';
      const partialOutput =
        budgetMetric !== undefined || recipe.policy.partialOutput
          ? await readPartialOutput()
          : undefined;
      // A retry may have stopped before it could confirm the prior attempt's projection.
      if (recipe.policy.partialOutput) delete previous.partialOutput;
      delete previous.failedCall;
      await cleanup.markPending();
      terminalSaveAttempted = true;
      await records.saveExperiment({
        ...previous,
        ...(!definition ? { initializationPending: true } : {}),
        ...(retryRef
          ? {
              recipeId: recipe.id,
              recipePath: recipe.sourcePath,
              recipe: recipe.toJSON(),
              reflectionEnabled: !!recipe.reflection,
              application: initial,
            }
          : {}),
        status,
        ...(recipe.delivery ? { finalMeasurement: 'unmet' } : {}),
        ...(official ? { official: official.summary } : {}),
        evolution:
          !activeEvolution && previous.evolution != null
            ? previous.evolution
            : evolutionSummary(recipe, activeEvolution),
        error: records.describeError(error),
        ...(failedCall && { failedCall }),
        ...(budgetMetric === undefined
          ? {}
          : { stopReason: 'budget-exhausted', budgetMetric }),
        ...(partialOutput === undefined ? {} : { partialOutput }),
        usage: budget.usage,
        finishedAt: new Date().toISOString(),
      });
      terminal = status;
      throw error;
    } finally {
      closeBusiness();
      let finalNotification: Promise<unknown> = Promise.resolve();
      if (terminal) {
        try {
          finalNotification = events.event
            .parallel('rsi/experiment-finished', {
              experimentId: id,
              recipeId: recipe.id,
              status: terminal,
            })
            .catch((error: unknown) =>
              diagnose('rsi/experiment-finished', error),
            );
        } catch (error) {
          diagnose('rsi/experiment-finished', error);
        }
      }
      events.stop();
      clearInterval(cancellationPoll);
      const cleanupJob = cleanup.start(
        drain,
        finalNotification,
        () => Promise.allSettled([...diagnostics]),
        terminal !== 'succeeded' && terminal !== 'degraded',
      );
      void cleanupJob.then(
        () => {
          if (this.cleanups.get(id) === cleanup) this.cleanups.delete(id);
        },
        () => {},
      );
      try {
        await cleanup.within(cleanupJob);
      } catch (error) {
        events.abort(undefined, error);
      }
      if (terminal) {
        const durationMs = Date.now() - started;
        const usage = budget.usage;
        logger.info('{experimentId} {status} in {duration}', {
          stage: 'Finished',
          experimentId: id,
          status: terminal,
          durationMs,
          duration: formatDuration(durationMs),
        });
        logger.info('{totals}', {
          stage: 'Usage',
          experimentId: id,
          usage,
          totals:
            Object.entries(usage)
              .map(([metric, amount]) => `${metric}=${amount}`)
              .join(' ') || 'operations=0',
        });
      }
    }
  }
}
