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

import type {
  ExperimentRecords,
  OperationCharge,
  CallOutcome,
} from '../storage/experiment-records.js';
import { activeTools } from '../services/agent-execution/runtime-tools.js';
import {
  isEvolutionBinding,
  scopeEvolutionCall,
} from '../evolution/bindings.js';
import { persistFact } from '../storage/persistence-error.js';
import {
  AgentDeliveryIncompleteError,
  OperationRejectedError,
} from '../../contracts/runtime/errors.js';
import { BindingSlots } from './binding-slots.js';
import { optionalWork, type BudgetContext } from './budget.js';
import { taskScope } from '../evolution/provenance.js';
import { pluginContext } from './strategy-context.js';
import { createStrategyView } from './strategy-facts.js';
import {
  strategyInvocations,
  nativeDefinition,
  observeValue,
  type NativeValue,
} from '../registry/strategy-plugin.js';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { getLogger } from '@logtape/logtape';
import { agentContract } from '../../contracts/index.js';
import { artifactSelectorContract } from '../../contracts/plugin-types/selector-artifacts.js';
import { metricSelectorContract } from '../../contracts/plugin-types/selector-metrics.js';
import { assertOwnedAgentProject } from '../../shared/agent-project.js';
import type {
  Binding,
  RuntimeContext,
  CallDecision,
  CallEventInfo,
  EventPipeline,
  FactStore,
  JsonObject,
  JsonValue,
  Operation,
  OperationDefinition,
} from '../../contracts/index.js';
import { object, digest, json, string } from '../../shared/json.js';
import { validate } from '../../shared/schema.js';
import { timedAgentCall } from '../../shared/agent-deadline.js';
import { withEventSignal } from '../services/events.js';
import {
  callLabel,
  formatDuration,
  scalarMetric,
  selectionLogDetails,
} from '../../shared/call-log.js';
import type { Registry } from '../registry/index.js';
import { matchesAgentAttempt } from './retry.js';
import {
  currentAnalysis,
  verifierContext,
  verifyTrainingAnalysis,
  type TrainingScope,
} from './training-analysis.js';
import {
  agentDeliveryKey,
  sealedAgentReplay,
} from '../services/agent-execution/delivery-key.js';
import { verifyEditSnapshot } from '../services/agent-execution/edit-snapshot.js';

const logger = getLogger(['arsi', 'runtime', 'manager']);

export interface CallSources {
  policySources: string[];
  policySourceBase?: string;
  memoryBranches?: string[];
}

/** Live Strategy metadata. Read on each admission, including after a handoff. */
export interface StrategyCalls {
  state(binding: string): JsonObject;
  sessionAttempt?(): string | undefined;
  stepPath?(): readonly string[];
  delivered?(): readonly string[];
  dataset?: JsonObject;
}

export interface CallExecutorOptions {
  strategy?: StrategyCalls;
  invokeNative?: CallExecutor['invokeNative'];
  sessionId?(): string;
  evidenceTime?: () => number;
  records: ExperimentRecords;
  protocolDigest?: string;
  trainingScope?: TrainingScope;
  registry: Registry;
  policyRevision?(): string | null;
  sources?: ReadonlyMap<string, CallSources>;
  /** Keep the call's logical identity while leasing the selected live binding. */
  aliases?: ReadonlyMap<string, string>;
  retryCalls?: ReadonlyMap<string, JsonObject>;
  retryRef?: string;
  onReusedCall?(receipt: JsonObject): void;
  context(binding: string, id: string, parent: RuntimeContext): RuntimeContext;
  binding(name: string): Binding | undefined;
  operation(
    bindingId: string,
    binding: Binding,
  ): Promise<{ operation: Operation; event: EventPipeline; release(): void }>;
  admit(
    context: RuntimeContext,
    publish: (operation?: OperationCharge) => Promise<void>,
  ): Promise<void>;
  diagnose(event: string, error: unknown): void;
  onFailure(
    error: unknown,
    context: RuntimeContext,
    receipt?: { callId: string; attemptId: string },
  ): void;
}
export interface CallExecutor {
  invoke(
    binding: string,
    input: JsonValue,
    context: RuntimeContext,
    path?: string,
    options?: CallOptions,
  ): Promise<JsonValue>;
  invokeNative(
    binding: string,
    input: unknown,
    context: RuntimeContext,
    path?: string,
    options?: { signal?: AbortSignal },
  ): Promise<unknown>;
  readonly pending: number;
  close(): void;
  idle(): Promise<void>;
  unconfirmed(): Promise<string[]>;
}

function restrictedInput(dataset: JsonObject, value: unknown): boolean {
  try {
    return taskScope(dataset, value) === 'restricted';
  } catch {
    // A native getter or Proxy can refuse inspection. Withhold its projection
    // without interrupting the actual execution.
    return true;
  }
}

interface CallOptions {
  /** A rejected admission has no instance to release. */
  onDispatch?(): void;
  metadata?: JsonObject;
  deadlineSignal?: AbortSignal;
  native?: NativeValue;
  callerSignal?: AbortSignal;
}

/** Validate the final decision from potentially untyped plugin listeners. */
export function assertCallAdmitted<T extends CallDecision>(
  decision: T,
): asserts decision is Extract<T, { kind: 'proceed' }> {
  if (
    !decision ||
    (decision.kind !== 'proceed' && decision.kind !== 'reject') ||
    (decision.kind === 'reject' &&
      (typeof decision.reason !== 'string' || !decision.reason.trim()))
  )
    throw new Error('Invalid call admission decision');
  if (decision.kind === 'reject')
    throw new Error(`Call admission rejected: ${decision.reason}`);
  if (decision.metadata !== undefined)
    object(decision.metadata, 'Call admission metadata');
}

export function callIdentity(
  experiment: string,
  bindingId: string,
  path: string,
  input: JsonValue,
  attempt?: string,
): string {
  return (
    'call-' +
    digest({
      experiment,
      bindingId,
      path,
      input,
      ...(attempt ? { attempt } : {}),
    }).slice(0, 32)
  );
}

/** Refuse ambiguous launches and identify deliveries whose original operation already completed. */
async function sealedTraceAttempt(
  facts: FactStore,
  prior: JsonObject,
): Promise<string | false> {
  let journal: JsonObject | undefined;
  try {
    journal = await facts.read(
      'agent-delivery',
      string(prior.agentDeliveryKey, 'Agent delivery key'),
    );
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
      throw error;
    // A running receipt can precede the journal write that starts execution.
    if (prior.status === 'unknown')
      throw Object.assign(
        new Error(
          'Cannot resume an Agent call with an unconfirmed execution outcome',
          { cause: error },
        ),
        { status: 'unknown' },
      );
  }
  if (
    journal &&
    journal.phase !== 'sealed' &&
    journal.phase !== 'settled' &&
    journal.phase !== 'returned'
  ) {
    throw Object.assign(
      new Error(
        'Previous Agent round did not settle; outcome remains unconfirmed',
      ),
      { status: 'unknown' },
    );
  }
  return journal?.phase === 'sealed'
    ? string(journal.traceAttemptId, 'Sealed Agent trace attempt')
    : false;
}

export function createCallExecutor(options: CallExecutorOptions): CallExecutor {
  const { records, context, admit } = options;
  const { id, store: facts } = records;
  const evolutionFacts: FactStore = {
    read: facts.read.bind(facts),
    list: facts.list.bind(facts),
    ...(facts.scan ? { scan: facts.scan.bind(facts) } : {}),
    async write(kind, key, value) {
      if (kind === 'candidates')
        throw new Error(
          'Runtime evolution calls cannot write Application candidates',
        );
      await persistFact(facts, kind, key, value);
    },
  };
  // A changed request has a different replay key, but still belongs to the same business call.
  const unfinishedAgentCalls = new Map<
    string,
    {
      receipts: JsonObject[];
      settled?: Promise<Map<string, string | false>>;
    }
  >();
  for (const [path, receipt] of options.retryCalls ?? []) {
    if (!path.startsWith('agent/') || receipt.status === 'succeeded') continue;
    const parent = string(receipt.parentCallId);
    const siblings = unfinishedAgentCalls.get(parent) ?? { receipts: [] };
    siblings.receipts.push(receipt);
    unfinishedAgentCalls.set(parent, siblings);
  }
  const active = new Map<string, Promise<JsonValue>>();
  const slots = new BindingSlots();
  const interruptedDeliveries = new Map(
    [...(options.retryCalls ?? [])].filter(([key]) =>
      key.startsWith('delivery/'),
    ),
  );
  const owners = new Map<string, string>();
  const uncertain = new Map<string, () => Promise<void>>();
  const childFailures = new Map<string, unknown>();
  let accepting = true;
  const invoke = async (
    bindingId: string,
    input: JsonValue,
    caller: BudgetContext,
    path?: string,
    {
      metadata,
      deadlineSignal,
      native,
      callerSignal,
      onDispatch,
    }: CallOptions = {},
  ): Promise<JsonValue> => {
    // Admission and registration run without an await, including for old contexts.
    if (!accepting)
      throw new Error('Experiment no longer accepts business calls');
    if (caller.experimentId !== id)
      throw new Error('Call belongs to another experiment');
    let definition: OperationDefinition;
    let agentInput: JsonObject | undefined;
    let analysis: JsonObject | undefined;
    let project: string | undefined;
    const instanceId = options.aliases?.get(bindingId) ?? bindingId;
    const official = bindingId === '_official';
    const optional =
      caller[optionalWork] ??
      (official
        ? 'acceptance'
        : isEvolutionBinding(bindingId)
          ? 'evolution'
          : undefined);
    try {
      const selected = options.binding(instanceId);
      if (!selected) throw new Error(`Unknown binding ${bindingId}`);
      definition = options.registry.get(selected.plugin);
      json(input);
      input = structuredClone(input);
      if (metadata !== undefined) metadata = structuredClone(metadata);
      validate(definition.contract.input_schema, input, `${bindingId} input`);
      const protocol = options.trainingScope?.protocol;
      if (
        protocol &&
        !official &&
        definition.contract.id === 'contract.agentbench'
      ) {
        const tasks = object(input).taskIds;
        if (
          !Array.isArray(tasks) ||
          tasks.some(
            (id) =>
              typeof id !== 'string' ||
              protocol.splits.validation.includes(id) ||
              protocol.splits.test.includes(id),
          )
        )
          throw new Error(
            'Cannot use held-out acceptance tasks in business calls',
          );
      }
      if (definition.contract.id === 'contract.proposer')
        analysis = currentAnalysis(object(input));
      if (
        caller[optionalWork] &&
        definition.contract.id === 'contract.application' &&
        ['commit', 'initialize'].includes(String(object(input).action))
      )
        throw new Error(
          'Runtime evolution calls cannot create Application candidates',
        );
      agentInput =
        definition.contract.id === agentContract.id ? object(input) : undefined;
      project =
        typeof agentInput?.cwd === 'string' ? agentInput.cwd : undefined;
      if (project !== undefined) {
        if (caller.agentProject === undefined) {
          const hash = basename(dirname(project));
          const projects = join(resolve(caller.directory), 'agent-projects');
          if (
            !isAbsolute(project) ||
            project !== join(projects, hash, 'project') ||
            !/^[a-f0-9]{64}$/.test(hash) ||
            agentInput?.role !== undefined
          )
            throw new Error(
              'Agent cwd must be a prepared project owned by this call',
            );
        } else if (
          project !== caller.agentProject ||
          agentInput?.role === undefined
        )
          throw new Error(
            'Agent delegates must use a named role in their parent project',
          );
      }
    } catch (error) {
      if (!optional) options.onFailure(error, caller);
      throw error;
    }
    // A Strategy samples afresh even for identical inputs. Initialization and
    // system operations have their own explicit reconciliation protocols.
    const strategy =
      !optional && path !== 'initialize' ? options.strategy : undefined;
    const sessionAttemptId = strategy?.sessionAttempt?.();
    const stepPath = strategy?.stepPath?.();
    const delivered = strategy?.delivered?.().slice() ?? [];
    const owner = strategy
      ? digest({
          binding: bindingId,
          parent: owners.get(caller.callId) ?? caller.bindingId,
          // Redirecting an identical request after other deliveries must
          // not silently consume an earlier interrupted operation.
          delivered: delivered.at(-1) ?? null,
          ...(agentInput && path?.startsWith('agent/')
            ? { occurrence: path.split('/').at(-1) }
            : {}),
          step: stepPath ?? [],
          session: options.sessionId?.() ?? null,
          scope: caller.scope?.id ?? null,
          revision: options.policyRevision?.() ?? null,
          ...(agentInput
            ? { tool: activeTools(caller)?.replayKey ?? null }
            : { input }),
        })
      : undefined;
    let delivery: JsonObject | undefined;
    if (owner && agentInput && interruptedDeliveries.size) {
      const binding = options.binding(instanceId)!;
      const projectRef =
        project && !caller.agentProject
          ? 'artifact:' + basename(dirname(project))
          : undefined;
      const pending = [...interruptedDeliveries.entries()].filter(
        ([, call]) =>
          call.agentOwner === owner &&
          matchesAgentAttempt(
            call,
            bindingId,
            binding,
            options.policyRevision?.() ?? null,
            agentInput,
            projectRef,
          ),
      );
      if (pending.length > 1)
        throw new Error(
          'Ambiguous interrupted Agent deliveries require reconciliation',
        );
      if (pending.length) {
        const [key, call] = pending[0]!;
        interruptedDeliveries.delete(key);
        delivery = call;
      }
    }
    const retryReceipt =
      !strategy &&
      path &&
      (caller.callId === 'root' || (agentInput && path.startsWith('agent/')))
        ? options.retryCalls?.get(path)
        : undefined;
    const callId = delivery
      ? string(delivery.callId)
      : strategy
        ? 'call-' + randomUUID().replaceAll('-', '')
        : typeof retryReceipt?.callId === 'string'
          ? retryReceipt.callId
          : callIdentity(
              id,
              bindingId,
              path ?? caller.callId,
              input,
              bindingId === '_application' &&
                ['acquire', 'release'].includes(String(object(input).action)) &&
                caller.idempotencyKey !== caller.callId
                ? caller.idempotencyKey
                : undefined,
            );
    const existing = active.get(callId);
    if (existing) return existing;
    if (owner) owners.set(callId, owner);
    const checkedOutput = (value: unknown): JsonValue => {
      json(value);
      const output = structuredClone(value);
      validate(
        definition.contract.output_schema,
        output,
        `${bindingId} output`,
      );
      if (
        bindingId === '_application' &&
        object(input).action !== object(output).action
      )
        throw new Error('Application returned wrong action');
      return output;
    };
    const sessionId = options.sessionId?.();
    const canReject = !!strategy;
    let handledRejection: OperationRejectedError | undefined;
    function rejection(name: string, message: string): OperationRejectedError {
      const error =
        name === 'AgentDeliveryIncompleteError'
          ? new AgentDeliveryIncompleteError(message)
          : new OperationRejectedError(message);
      return Object.assign(error, { name });
    }
    let failedReceipt: { callId: string; attemptId: string } | undefined;
    const job = (async (): Promise<JsonValue> => {
      let ctx = scopeEvolutionCall(context(bindingId, callId, caller));
      if (callerSignal)
        ctx = ctx.extend({
          signal: AbortSignal.any([ctx.signal, callerSignal]),
        });
      const parentSignal = ctx.signal;
      if (deadlineSignal)
        ctx = ctx.extend({ signal: deadlineSignal, [timedAgentCall]: callId });
      let projectArtifactRef: string | undefined;
      if (project !== undefined) {
        if (caller.agentProject === undefined) {
          const hash = basename(dirname(project));
          await assertOwnedAgentProject(caller.directory, project);
          projectArtifactRef = `artifact:${hash}`;
        }
        ctx = ctx.extend({ agentProject: project });
      }

      const prior = await records.call(callId);
      const reportReuse =
        options.onReusedCall &&
        caller.callId === 'root' &&
        (path === 'initialize' || path?.startsWith('steps/'))
          ? options.onReusedCall
          : undefined;
      // Read the active binding after the receipt lookup, in the same turn as lease acquisition.
      const binding = options.binding(instanceId);
      if (!binding) throw new Error(`Unknown binding ${bindingId}`);
      const policyRevisionRef = options.policyRevision?.();
      const bindingConfigDigest =
        policyRevisionRef !== undefined ? digest(binding.config) : undefined;
      if (
        prior &&
        policyRevisionRef !== undefined &&
        !agentInput &&
        path?.startsWith('steps/') &&
        (prior.path !== path ||
          prior.bindingId !== bindingId ||
          prior.contractId !== definition.contract.id ||
          prior.pluginId !== binding.plugin ||
          prior.policyRevisionRef !== policyRevisionRef ||
          prior.bindingConfigDigest !== bindingConfigDigest ||
          digest(prior.input) !== digest(input))
      )
        throw new Error(
          'Saved call does not match the active Policy at ' + path,
        );
      if (
        prior &&
        policyRevisionRef !== undefined &&
        !agentInput &&
        (prior.status === 'unknown' || prior.status === 'running')
      )
        throw Object.assign(
          new Error(
            'Cannot repeat a call with an unconfirmed outcome: ' +
              (path ?? callId),
          ),
          { status: 'unknown' },
        );
      const sameRequest =
        !prior ||
        !options.retryRef ||
        !agentInput ||
        matchesAgentAttempt(
          prior,
          bindingId,
          binding,
          policyRevisionRef ?? null,
          agentInput,
          projectArtifactRef,
        );
      if (
        canReject &&
        sameRequest &&
        prior?.status === 'failed' &&
        typeof prior.policyRejection === 'string' &&
        typeof prior.error === 'string'
      ) {
        ctx.signal.throwIfAborted();
        handledRejection = rejection(prior.policyRejection, prior.error);
        throw handledRejection;
      }
      if (sameRequest && prior?.status === 'succeeded') {
        const output = checkedOutput(prior.output);
        if (agentInput?.capture)
          await verifyEditSnapshot(ctx, string(object(output).snapshotRef));
        if (agentInput)
          activeTools(ctx)?.restoreReceipt?.(object(prior.metadata ?? {}));
        if (agentInput && caller.callId !== 'root')
          await records.reuseAgent(prior, caller.idempotencyKey);
        reportReuse?.(prior);
        return output;
      }
      let deliveryKey: string | undefined;
      let traceAttemptId: string | false = false;
      if (agentInput) {
        const priorDeliveryKey = prior
          ? string(prior.agentDeliveryKey, 'Agent delivery key')
          : callId;
        const siblings = unfinishedAgentCalls.get(caller.callId);
        if (siblings) {
          siblings.settled ??= Promise.all(
            siblings.receipts.map(
              async (call) =>
                [
                  string(call.callId),
                  await sealedTraceAttempt(facts, call),
                ] as const,
            ),
          ).then((entries) => new Map(entries));
        }
        const sealedCalls = siblings ? await siblings.settled : undefined;
        if (prior) {
          const sealed =
            sealedCalls?.get(callId) ??
            (await sealedTraceAttempt(facts, prior));
          traceAttemptId = sameRequest && sealed;
        }
        deliveryKey = sameRequest
          ? priorDeliveryKey
          : callId +
            '-' +
            digest({
              previousJournal: priorDeliveryKey,
              input: {
                ...agentInput,
                cwd: projectArtifactRef ?? agentInput.cwd,
              },
              binding,
              revision: policyRevisionRef ?? null,
            });
        ctx = ctx.extend({
          [agentDeliveryKey]: deliveryKey,
          [sealedAgentReplay]: Boolean(traceAttemptId),
        });
      }
      ctx.signal.throwIfAborted();
      const info: CallEventInfo = {
        experimentId: id,
        callId,
        bindingId,
        path: path ?? caller.callId,
        parentCallId: caller.callId,
        bindingRef: binding.plugin,
        policyRevisionRef: policyRevisionRef ?? null,
      };
      if (optional) {
        ctx = ctx.extend({
          [optionalWork]: optional,
          facts: evolutionFacts,
          async recordCandidate() {
            throw new Error(
              'Runtime evolution calls cannot create Application candidates',
            );
          },
        });
      }
      const lease = await options.operation(instanceId, binding);
      ctx = ctx.extend({ event: lease.event });
      const freshAttempt =
        prior && options.retryRef && options.retryRef !== prior.retryRef;
      try {
        let analysisSourceAttempt: string | undefined;
        if (analysis) {
          if (!options.trainingScope || caller.callId !== 'root' || !path)
            throw new Error(
              'trainingAnalysis requires an authorized Policy call',
            );
          analysisSourceAttempt = await verifyTrainingAnalysis(
            ctx,
            options.trainingScope,
            binding,
            object(input).parent!,
            analysis,
            policyRevisionRef,
            options.sources?.get(path)?.policySources ?? delivered,
          );
          ctx.signal.throwIfAborted();
        }
        // A preflight runs inside its caller's budget and may repeat after a rejected delivery.
        if (
          bindingId === '_application' &&
          object(input).action === 'validate'
        ) {
          ctx.signal.throwIfAborted();
          try {
            const output = checkedOutput(
              await lease.operation.execute(input, ctx),
            );
            ctx.signal.throwIfAborted();
            return output;
          } catch (error) {
            if (error instanceof OperationRejectedError)
              ctx.signal.throwIfAborted();
            throw error;
          }
        }
        if (
          prior &&
          (!freshAttempt ||
            (sameRequest &&
              !['failed', 'cancelled', 'unknown', 'running'].includes(
                String(prior.status),
              )))
        ) {
          throw new Error(`Call ${callId} requires a new resume attempt`);
        }
        ctx.signal.throwIfAborted();
        const attemptId = prior ? digest(prior).slice(0, 24) : undefined;
        const recoveredFrom = attemptId ? `${callId}-${attemptId}` : null;
        if (attemptId && recoveredFrom) {
          ctx = ctx.extend({
            idempotencyKey: recoveredFrom,
            directory: join(ctx.directory, 'attempts', attemptId),
          });
        }
        // Keep the scoped identity even when the process stops before tool
        // metadata can be published with the final receipt.
        const toolKey = agentInput && activeTools(ctx)?.replayKey;
        const receipt: JsonObject = {
          ...info,
          ...(strategy ? { strategyCall: true } : {}),
          // Native values can be omitted from JSON projections. Classify tasks
          // independently of observability before the plugin starts.
          ...(native &&
          strategy?.dataset &&
          restrictedInput(strategy.dataset, native.input)
            ? { restrictedInput: true }
            : {}),
          ...(sessionAttemptId ? { sessionAttemptId } : {}),
          ...(stepPath?.length ? { stepPath: [...stepPath] } : {}),
          ...(sessionId ? { sessionId: prior?.sessionId ?? sessionId } : {}),
          ...(options.protocolDigest
            ? { protocolDigest: options.protocolDigest }
            : {}),
          ...(path
            ? (options.sources?.get(path) ??
              (strategy && caller.callId === 'root'
                ? {
                    policySources: delivered.filter(
                      (item) => item !== 'initialize',
                    ),
                  }
                : undefined))
            : undefined),
          pluginId: binding.plugin,
          ...(binding.plugin.startsWith('local.') &&
          definition.implementationDigest
            ? { pluginArtifactDigest: definition.implementationDigest }
            : {}),
          contractId: definition.contract.id,
          ...(definition.contract.selectionEvidence
            ? { selectionEvidence: definition.contract.selectionEvidence }
            : {}),
          status: 'running',
          ...(policyRevisionRef !== undefined
            ? { bindingConfigDigest: bindingConfigDigest! }
            : {}),
          input,
          ...(deliveryKey
            ? {
                agentBindingDigest: digest(binding.config),
                agentDeliveryKey: deliveryKey,
                ...(owner ? { agentOwner: owner } : {}),
                ...(toolKey ? { agentToolKey: toolKey } : {}),
                ...(traceAttemptId ? { traceAttemptId } : {}),
              }
            : {}),
          ...(metadata === undefined ? {} : { metadata }),
          ...(projectArtifactRef === undefined
            ? {}
            : {
                agentProjectArtifactRef: projectArtifactRef,
              }),
          startedAt: new Date(
            options.evidenceTime?.() ?? Date.now(),
          ).toISOString(),
          ...(recoveredFrom ? { recoveredFrom } : {}),
          ...(options.retryRef ? { retryRef: options.retryRef } : {}),
          ...(attemptId ? { attemptId } : {}),
          ...(analysisSourceAttempt ? { analysisSourceAttempt } : {}),
        };
        const applicationAction =
          bindingId === '_application' ? object(input).action : undefined;
        const label = callLabel(
          bindingId,
          path?.startsWith('agent/') ? undefined : path,
          applicationAction,
        );
        const activeTask = {
          id: callId,
          label,
          parentId: caller.callId === 'root' ? undefined : caller.callId,
        };
        const finishedTask = { ...activeTask, done: true };
        const start = performance.now();
        const timing = () => {
          const durationMs = performance.now() - start;
          return { durationMs, duration: formatDuration(durationMs) };
        };
        let committed = false;
        let revisionDelivered = false;
        // Serialize final receipts with any late settlement after a cleanup timeout.
        let writes = Promise.resolve();
        const commit = (value: CallOutcome): Promise<boolean> => {
          const write = writes.then(async () => {
            if (committed) return false;
            const toolMetadata =
              agentInput &&
              activeTools(ctx)?.receiptMetadata?.(bindingId, agentInput);
            await records.finishCall(receipt, {
              ...value,
              ...(revisionDelivered ? { revisionDelivered } : {}),
              ...(toolMetadata
                ? {
                    metadata: {
                      ...object(receipt.metadata ?? {}),
                      ...toolMetadata,
                    },
                  }
                : {}),
              finishedAt: new Date(
                options.evidenceTime?.() ?? Date.now(),
              ).toISOString(),
            });
            committed = true;
            uncertain.delete(callId);
            return true;
          });
          writes = write.then(
            () => {},
            () => {},
          );
          return write;
        };
        const markUnknown = async (): Promise<void> => {
          if (
            await commit({
              status: 'unknown',
              error: 'Business work did not settle before cleanup deadline',
            })
          ) {
            logger.error('{label} {duration}: Outcome unconfirmed', {
              ...info,
              label,
              stage: 'Failed',
              status: 'unknown',
              activeTask: finishedTask,
              ...timing(),
            });
            try {
              void ctx.event
                .parallel('rsi/call-unknown', { ...info, status: 'unknown' })
                .catch((error: unknown) =>
                  options.diagnose('rsi/call-unknown', error),
                );
            } catch (error) {
              options.diagnose('rsi/call-unknown', error);
            }
          }
        };
        const startAttempt = async (operation?: OperationCharge) => {
          await mkdir(ctx.directory, { recursive: true });
          if (!accepting)
            throw new Error('Experiment no longer accepts business calls');
          const opening = records.startCall(
            receipt,
            operation,
            prior ?? undefined,
          );
          // A terminal receipt must follow its start, even if cancellation came first.
          uncertain.set(callId, () => opening.then(markUnknown));
          try {
            await opening;
          } catch (error) {
            uncertain.delete(callId);
            throw error;
          }
        };
        // Acquiring a managed instance covers its mandatory release. Keep the
        // cleanup receipt even after admission for more business work runs out.
        if (
          traceAttemptId ||
          (applicationAction === 'release' && path === 'release')
        )
          await startAttempt();
        else await admit(ctx, startAttempt);
        if (agentInput) activeTools(ctx)?.bindAttempt?.(receipt);
        logger.debug('Running {label}', { ...info, label, activeTask });
        let output: JsonValue;
        try {
          const decision = await ctx.event.waterfall(
            'rsi/before-call',
            withEventSignal(
              { ...info, status: 'running' as const },
              agentInput ? ctx.signal : undefined,
            ),
            async () => ({ kind: 'proceed' }),
          );
          ctx.signal.throwIfAborted();
          assertCallAdmitted(decision);
          if (decision.metadata !== undefined) {
            const admitted = structuredClone(decision.metadata);
            const write = writes.then(async () => {
              if (committed)
                throw new Error(`Call ${callId} outcome remains unconfirmed`);
              // Agent preparation owns the provenance of the submitted input.
              receipt.metadata = { ...admitted, ...metadata };
              await records.updateCallMetadata(receipt, receipt.metadata);
            });
            writes = write.then(
              () => {},
              () => {},
            );
            await write;
          }
          if (
            options.protocolDigest &&
            definition.contract.id === 'contract.agentbench'
          ) {
            const tasks = object(input).taskIds;
            if (Array.isArray(tasks))
              await ctx.charge('evaluationTasks', tasks.length);
          }
          if (definition.contract.id === 'contract.verifier') {
            if (!options.trainingScope || caller.callId !== 'root' || !path)
              throw new Error('Verifier requires an authorized Policy call');
            ctx = await verifierContext(
              ctx,
              options.trainingScope,
              object(input),
            );
          }
          const releaseSlot = strategy
            ? await slots.acquire(
                instanceId,
                definition.concurrency?.maxInFlight,
                callId,
                caller.callId,
                ctx.signal,
              )
            : undefined;
          try {
            if (strategy) {
              strategyInvocations.set(ctx, {
                value: native,
                context: (config, inject) =>
                  pluginContext(
                    ctx,
                    config,
                    inject,
                    strategy,
                    createStrategyView(
                      ctx,
                      () => delivered,
                      strategy.dataset,
                      records,
                    ),
                    (name, payload, owner, childPath, settings) =>
                      options.invokeNative
                        ? options.invokeNative(
                            name,
                            payload,
                            owner,
                            childPath,
                            settings,
                          )
                        : invokeNative(
                            name,
                            payload,
                            owner,
                            childPath,
                            settings,
                          ),
                    () =>
                      strategyInvocations.has(ctx) &&
                      active.has(callId) &&
                      accepting,
                  ),
              });
            }
            ctx.signal.throwIfAborted();
            revisionDelivered = Boolean(
              strategy && policyRevisionRef && !bindingId.startsWith('_'),
            );
            onDispatch?.();
            const result = await lease.operation.execute(input, ctx);
            output = checkedOutput(result);
            if (ctx.scope || callerSignal) ctx.signal.throwIfAborted();
          } finally {
            strategyInvocations.delete(ctx);
            releaseSlot?.();
          }
          if (
            !(await commit({
              status: 'succeeded',
              output,
            }))
          )
            throw new Error(`Call ${callId} outcome remains unconfirmed`);
        } catch (error) {
          const explicit =
            error && typeof error === 'object' && 'status' in error
              ? error.status
              : undefined;
          const status =
            explicit === 'unknown'
              ? 'unknown'
              : explicit === 'cancelled' ||
                  (parentSignal.aborted &&
                    !(
                      childFailures.has(callId) &&
                      childFailures.get(callId) === error
                    ))
                ? 'cancelled'
                : 'failed';
          const message = records.describeError(error);
          const rejected =
            canReject &&
            status === 'failed' &&
            error instanceof OperationRejectedError &&
            (explicit === undefined || explicit === 'failed') &&
            !parentSignal.aborted;
          if (
            await commit({
              status,
              error: message,
              ...(rejected ? { policyRejection: error.name } : {}),
              measurementRef:
                error && typeof error === 'object' && 'measurementRef' in error
                  ? String(error.measurementRef)
                  : null,
            })
          ) {
            if (rejected) handledRejection = rejection(error.name, message);
            else if (status !== 'cancelled')
              failedReceipt = { callId, attemptId: recoveredFrom ?? callId };
            const details = {
              ...info,
              label,
              status,
              error,
              activeTask: finishedTask,
              ...timing(),
            };
            if (status === 'cancelled')
              logger.warn('{label} {duration}', {
                ...details,
                stage: 'Cancelled',
              });
            else
              logger.error('{label} {duration}', {
                ...details,
                stage: 'Failed',
              });
            // Preserve a failure as it propagates through its owning calls,
            // even after supervision has cancelled the other branches.
            if (status === 'failed' && uncertain.has(caller.callId))
              childFailures.set(caller.callId, error);
            try {
              if (status === 'cancelled')
                await ctx.event.parallel('rsi/call-cancelled', {
                  ...info,
                  status,
                });
              else if (status === 'unknown')
                await ctx.event.parallel('rsi/call-unknown', {
                  ...info,
                  status,
                });
              else
                await ctx.event.parallel('rsi/call-failed', {
                  ...info,
                  status,
                });
            } catch (notificationError) {
              options.diagnose(`rsi/call-${status}`, notificationError);
            }
          }
          if (handledRejection) throw handledRejection;
          throw error;
        } finally {
          childFailures.delete(callId);
          logger.trace('Settled {label}', {
            ...info,
            label,
            activeTask: finishedTask,
          });
        }
        const completion = {
          ...info,
          label,
          activeTask: finishedTask,
          ...timing(),
        };
        const refs =
          output && typeof output === 'object' && !Array.isArray(output)
            ? output
            : undefined;
        const candidateRef = refs?.candidateRef ?? refs?.initialCandidateRef;
        const measurementRef = refs?.measurementRef;
        const reference =
          typeof candidateRef === 'string'
            ? ` · candidate ${candidateRef}`
            : typeof measurementRef === 'string'
              ? ` · measurement ${measurementRef}`
              : '';
        const contractId = definition.contract.id;
        let meanReward: number | undefined;
        if (
          typeof measurementRef === 'string' &&
          !definition.contract.selectionEvidence &&
          contractId !== metricSelectorContract.id &&
          contractId !== artifactSelectorContract.id
        ) {
          try {
            const measurement = await ctx.readMeasurement(measurementRef);
            if (measurement.callId === callId)
              meanReward = scalarMetric(measurement.metrics, 'meanReward');
          } catch {
            // A completion score is optional once the call has committed.
          }
        }
        logger.info('{label} {duration}{reference}', {
          ...completion,
          stage: 'Completed',
          candidateRef,
          measurementRef,
          reference,
          applicationAction,
          ...(meanReward === undefined ? {} : { meanReward }),
          ...(contractId === metricSelectorContract.id
            ? { selection: selectionLogDetails(output) }
            : {}),
        });
        // Notification errors do not undo a settled optional update.
        const eventName = 'rsi/call-succeeded';
        try {
          await ctx.event.parallel(eventName, {
            ...info,
            status: 'succeeded',
            ...(typeof measurementRef === 'string' ? { measurementRef } : {}),
          });
        } catch (error) {
          if (optional) options.diagnose(eventName, error);
          else
            throw new Error(`Event handling failed: ${eventName}`, {
              cause: error,
            });
        }
        return output;
      } finally {
        lease.release();
      }
    })();
    const supervised = job.catch((error) => {
      const callerCanHandle =
        (callerSignal?.aborted &&
          !caller.signal.aborted &&
          error === callerSignal.reason) ||
        (handledRejection !== undefined && error === handledRejection) ||
        (active.has(caller.callId) &&
          error instanceof OperationRejectedError) ||
        (!canReject &&
          path?.startsWith('steps/') &&
          error instanceof AgentDeliveryIncompleteError);
      if (!optional && !callerCanHandle)
        options.onFailure(error, caller, failedReceipt);
      throw error;
    });
    active.set(callId, supervised);
    void supervised
      .finally(() => {
        active.delete(callId);
      })
      .catch(() => {});
    return supervised;
  };
  const invokeNative: CallExecutor['invokeNative'] = async (
    binding,
    input,
    caller,
    path,
    settings,
  ) => {
    const selected = options.binding(options.aliases?.get(binding) ?? binding);
    if (selected && nativeDefinition(options.registry.get(selected.plugin))) {
      const value: NativeValue = { input };
      await invoke(binding, observeValue(input), caller, path, {
        native: value,
        callerSignal: settings?.signal,
      });
      return value.output;
    }
    json(input);
    return invoke(binding, input, caller, path, {
      callerSignal: settings?.signal,
    });
  };
  return {
    invoke,
    invokeNative,
    get pending() {
      return active.size;
    },
    close() {
      accepting = false;
    },
    async idle() {
      while (active.size) await Promise.allSettled([...active.values()]);
    },
    async unconfirmed() {
      await Promise.allSettled([...uncertain.values()].map((mark) => mark()));
      return [...uncertain.keys()];
    },
  };
}
