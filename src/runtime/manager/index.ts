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
import { agentProcessLauncher } from '../services/agent-execution/process.js';
import { redactConfiguration } from '../../shared/errors.js';
import { formatDuration } from '../../shared/call-log.js';
import { join, resolve, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { getConfig, getLogger, withContext } from '@logtape/logtape';
import type {
  ArtifactStore,
  FactStore,
  Binding,
  JsonObject,
  JsonValue,
} from '../../contracts/index.js';
import {
  agentContract,
  type AgentInput,
} from '../../contracts/plugin-types/agent.js';
import { parseConfig } from '../../shared/schema.js';
import { agentExecutionTimeoutMs } from '../../shared/agent-deadline.js';
import { RuntimeContext } from '../../contracts/runtime/context.js';
import type { ExperimentFinishedEvent } from '../../contracts/runtime/events.js';
import { object, string, digest } from '../../shared/json.js';
import { readYaml } from '../loaders/yaml.js';
import {
  callIdentity,
  createCallExecutor,
  type CallExecutor,
} from './calls.js';
import { createAgentInvoker } from './invoke-agent.js';
import { Instances } from './instances.js';
import { acquireExecutionLock, isWatchdogActive } from './execution-lock.js';
import { ManagedEvents } from '../services/events.js';
import { FileWorkspaces, safeId } from '../storage/index.js';
import type { Registry } from '../registry/index.js';
import { Recipe } from '../loaders/recipe.js';
import { Policy } from '../policy/index.js';
import {
  assertDefinitionLock,
  definitionArchiveId,
  lockDefinition,
  parseLockedReflection,
  parseLockedMemory,
  readResourceOrigins,
} from './definition-lock.js';
import { ExperimentFacts } from './facts.js';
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
import { RuntimeEvolutionActivation } from './activation.js';
import { exportStrategy, portableRevision } from '../evolution/portable.js';
import { projectionTransitions } from '../evolution/strategy.js';
import { RuntimeEvolutionCoordinator } from '../evolution/coordinator.js';
import { MemoryDelivery } from '../evolution/memory-delivery.js';
import { initializeMemory } from '../evolution/memory.js';
import {
  acquireResourceGate,
  type ResourceGate,
} from '../evolution/exclusion.js';
import {
  RevisionApplication,
  MemoryApplication,
} from '../evolution/application.js';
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
        memory: source.memory ?? null,
        reflection: source.reflection ?? null,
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
      this.execute(recipePath, attempt, session);
    const job = options[workerAttempt]
      ? execute(options)
      : runWithWatchdog(this, recipePath, options, session, execute);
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
  reflection(): RevisionApplication {
    return new RevisionApplication({
      directory: this.directory,
      rootDirectory: this.rootDirectory,
      facts: this.facts,
      artifactsFor: this.artifactsFor,
    });
  }
  memory(): MemoryApplication {
    return new MemoryApplication({
      directory: this.directory,
      rootDirectory: this.rootDirectory,
      facts: this.facts,
      artifactsFor: this.artifactsFor,
    });
  }
  private async execute(
    recipePath: string,
    options: AttemptOptions,
    session: RunSession,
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
    controller: AbortController,
    releaseLock: () => Promise<void>,
  ): Promise<JsonObject> {
    const { id, continuing } = identity;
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
        recipe = await Recipe.fromJSON(proposed, this.options.registry, {
          sourcePath: recipePath,
          lockedTrust: object(locked.trust ?? {}),
          rootDirectory: this.rootDirectory,
          runtimeDirectory: this.directory,
          lockedEvolution: true,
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
          ...(locked.memory
            ? { memory: parseLockedMemory(locked.memory) }
            : {}),
          ...(locked.reflection
            ? { reflection: parseLockedReflection(locked.reflection) }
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
        );
        if (
          recipe.reflection?.strategy &&
          digest(locked.bindingVersions) !== digest(definition.bindingVersions)
        )
          throw new Error(
            'Retry cannot replace bindings underneath an online Policy revision',
          );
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
            lockedEvolution: true,
            ...(definition.memory
              ? { memory: parseLockedMemory(definition.memory) }
              : {}),
            ...(definition.reflection
              ? { reflection: parseLockedReflection(definition.reflection) }
              : {}),
          },
        );
        await archiveUnresolvedCleanup(facts, id, archiveId);
        await records.lockDefinition(definition, {
          ref: archiveId,
          value: locked,
        });
        resourceOrigins = readResourceOrigins(definition);
      } else {
        await assertCleanupResolved(facts, id);
        await records.assertNew();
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
    let services: RuntimeContext;
    const cleanupMs = recipe.budget.cleanupReserveMs;
    let acceptingBusiness = true;
    let terminalSaveAttempted = false;
    let terminal: ExperimentFinishedEvent['status'] | undefined;
    const assertBusiness = (): void => {
      if (!acceptingBusiness)
        throw new Error('Experiment no longer accepts business calls');
    };
    const context = (
      bindingId: string,
      callId: string,
      parent = services,
    ): RuntimeContext =>
      parent.extend({
        callId,
        bindingId,
        idempotencyKey: callId,
        directory: join(this.directory, 'experiments', id, 'traces', callId),
      });
    const diagnostics = new Set<Promise<void>>();
    const businessTasks = new Set<Promise<unknown>>();
    const businessWait = async <T>(
      job: Promise<T>,
      waitSignal = signal,
    ): Promise<T> => {
      businessTasks.add(job);
      void job.finally(() => businessTasks.delete(job)).catch(() => {});
      let abort: (() => void) | undefined;
      try {
        return await Promise.race([
          job,
          new Promise<never>((_resolve, reject) => {
            abort = () => reject(waitSignal.reason);
            if (waitSignal.aborted) abort();
            else waitSignal.addEventListener('abort', abort, { once: true });
          }),
        ]);
      } finally {
        if (abort) waitSignal.removeEventListener('abort', abort);
      }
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
    const events = new ManagedEvents({
      runDetached:
        watchdogDispatch && ((notify) => watchdogDispatch.independent(notify)),
      context: (bindingId, listenerId, instanceSignal) =>
        context(bindingId, listenerId).extend({
          signal: AbortSignal.any([signal, instanceSignal]),
        }),
      diagnostic: ({ eventName, bindingId, listenerId, error }) =>
        diagnose(eventName, error, {
          bindingId: bindingId ?? null,
          listenerId: listenerId ?? null,
        }),
    });
    attempt?.dispatch.subscribe(events, attempt.terminal);
    const registry =
      recipe.localRegistry ??
      (recipe.security.pluginRuntime
        ? this.options.registry.experimentView()
        : this.options.registry);
    const instances = new Instances(registry, events, (bindingId) =>
      context(bindingId, 'instance-' + randomUUID()),
    );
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
    const charge = async (
      metric: string,
      amount: number,
      ctx: RuntimeContext,
    ): Promise<void> => {
      assertBusiness();
      await budget.charge(metric, amount, ctx);
    };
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
          lockedEvolution: true,
          ...(locked.memory
            ? { memory: parseLockedMemory(locked.memory) }
            : {}),
          ...(locked.reflection
            ? { reflection: parseLockedReflection(locked.reflection) }
            : {}),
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
        protocol?.splits.train ??
        (limits ? trainingTasks(recipe.policyConfig.dataset) : []);
      const policy = recipe.policy;
      const bindings: Record<string, Binding> = Object.fromEntries(
        Object.entries(recipe.bindings).map(([name, binding]) => [
          name,
          binding.toJSON(),
        ]),
      );
      const { reflection, memory } = recipe;
      for (const [name, module] of [
        ['_memory', memory],
        ['_reflection', reflection],
      ] as const) {
        if (module)
          bindings[name] = { plugin: module.plugin, config: module.config };
      }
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
      const delivery = memory ? new MemoryDelivery(artifacts) : undefined;
      if (delivery) {
        const scope = events.prepare('_memoryDelivery', 'last');
        scope.event.on('rsi/before-agent-invoke', (event, next) =>
          delivery.prepare(event, next),
        );
        events.activate(scope);
      }
      const experimentFacts = new ExperimentFacts(
        records,
        artifacts,
        registry,
        (bindingId) =>
          bindingId === officialBinding
            ? grader?.plugin
            : activation.bindings[bindingId]?.plugin,
      );
      const sources =
        memory || reflection || limits
          ? new Map<string, string[]>()
          : undefined;
      const calls = createCallExecutor({
        sources,
        ...(protocol ? { protocolDigest: digest(protocol) } : {}),
        records,
        registry,
        revisionRefs: activation.revisionRefs,
        ...(reflection
          ? {
              policyRevision: () => activation.reflectionRevisionRef,
              grantedFields: (name) => grantedFields(reflection, name),
            }
          : {}),
        memoryForBinding: (name) =>
          memory?.consumers.includes(name) ? activation.memory : null,
        retryCalls,
        repairs,
        retryRef,
        onReusedCall: reportReused && ((call) => reportReused([call])),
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
        operation: (bindingId, binding) =>
          instances.acquire(bindingId, binding),
        admit(ctx, publish) {
          assertBusiness();
          return budget.admit(ctx, publish);
        },
        diagnose,
        onFailure: (error, caller) => {
          if (!caller.scope && !signal.aborted) {
            failureCause = error;
            stopping.abort(error);
          }
        },
      });
      activeCalls = calls;
      const isAgentBinding = (name: string): boolean => {
        const binding = activation.bindings[name];
        return (
          !!binding &&
          registry.get(binding.plugin).contract.id === agentContract.id
        );
      };
      const invokeAgent = createAgentInvoker(calls, delivery, (name) => {
        const binding = activation.bindings[name];
        if (!binding) throw new Error(`Unknown Agent ${name}`);
        const definition = registry.get(binding.plugin);
        if (definition.contract.id !== agentContract.id)
          throw new Error(`Binding ${name} does not implement contract.agent`);
        return agentExecutionTimeoutMs(definition.configSchema, binding.config);
      });
      const dispatchBinding = (
        binding: string,
        input: JsonValue,
        caller: RuntimeContext,
        path?: string,
      ): Promise<JsonValue> =>
        isAgentBinding(binding)
          ? invokeAgent.call(
              caller,
              binding,
              parseConfig<AgentInput>(
                agentContract.input_schema,
                input,
                `${binding} input`,
              ),
              undefined,
              path,
            )
          : calls.invoke(binding, input, caller, path);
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
      const admit = <T>(work: () => Promise<T>): Promise<T> =>
        dispatch ? dispatch.run(work) : work();
      services = execution.extend({
        event: events.event,
        get signal() {
          return signal;
        },
        get cleanup() {
          return cleanup.signal;
        },
        runAgentProcess(this: RuntimeContext, spec, onLine) {
          return agentProcessLauncher({
            project: this.agentProject ?? this.directory,
            signal: this.signal,
          })(spec, onLine);
        },
        async charge(this: RuntimeContext, metric, amount) {
          return charge(metric, amount, this);
        },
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
          if (binding === '_memory' || binding === '_reflection')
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
          return admit(() => invokeAgent.call(this, ref, input, options));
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
            const instanceId =
              'instance-' +
              digest({
                callId: ctx.idempotencyKey,
                candidateRef,
                capability,
              }).slice(0, 32);
            let error: unknown;
            try {
              const acquire = object(
                await calls.invoke(
                  '_application',
                  { action: 'acquire', candidateRef, capability, instanceId },
                  ctx,
                  'acquire',
                ),
              );
              return await use(object(acquire.execution));
            } catch (caught) {
              error = caught;
              throw caught;
            } finally {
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
          });
        },
      });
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
        dataset: protocol
          ? {
              trainTaskIds: protocol.splits.train,
              validationTaskIds: protocol.splits.validation,
              testTaskIds: protocol.splits.test,
            }
          : recipe.policyConfig.dataset,
        policy,
        context: root,
        summaryEvidence:
          this.options.registry.context.get('rsiSummaryEvidence'),
        directory: this.directory,
        dispatch,
        memory,
        reflection,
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
        invoke: (binding, input, path, scope, validateResourceEdit) =>
          businessWait(
            calls.invoke(
              binding,
              input,
              root.extend({
                scope,
                signal: scope.signal,
                validateResourceEdit,
              }),
              path,
            ),
            scope.signal,
          ),
      });
      if (continuing) {
        await evolution.restore();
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
      if (memory || reflection) {
        const scope = events.prepare('_evolutionBoundaries');
        evolution.subscribe(scope.event);
        events.activate(scope);
      }
      if (memory && !activation.memory)
        await initializeMemory({
          config: memory,
          experimentId: id,
          facts,
          artifacts,
          sourceDirectory:
            resourceOrigins._memory?.['/directory'] ?? memory.seed?.directory,
          save: (value) => activation.initializeMemory(value),
        });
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
          continuation: evolution.strategy?.progress,
          traceSources: sources
            ? (path, paths) => {
                sources.set(path, paths);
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
              if (official || reflection || isAgentBinding(binding))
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
        evolution: activation.summary,
        usage: budget.usage,
        durationMs: Date.now() - Date.parse(experimentStartedAt),
        finishedAt: new Date().toISOString(),
      };
      if (result.status === 'degraded' && policy.partialOutput) {
        const partial = await readPartialOutput();
        if (partial !== undefined) complete.partialOutput = partial;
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
      await cleanup.markPending();
      terminalSaveAttempted = true;
      await records.saveExperiment({
        ...previous,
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
        evolution: activeEvolution?.summary ??
          previous.evolution ?? {
            memoryRef: null,
            memoryArtifactRef: null,
            revisionRefs: {},
          },
        error: records.describeError(error),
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
