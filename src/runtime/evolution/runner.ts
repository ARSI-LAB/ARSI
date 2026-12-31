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

import { evolutionFailures, evolutionObserver } from './health.js';

import { persistFact, PersistenceError } from '../storage/persistence-error.js';
import { ExperimentBudgetExceeded } from '../manager/budget.js';
import type {
  Binding,
  BudgetScope,
  JsonObject,
  JsonValue,
  OperationDefinition,
  RuntimeContext,
  MemoryRuntime,
} from '../../contracts/index.js';
import type { SummaryEvidence } from '../../contracts/models/summary-evidence.js';
import { digest, string } from '../../shared/json.js';
import { errorText } from '../../shared/errors.js';
import { optionalFact } from '../../shared/optional-fact.js';
import {
  collectEvolutionEvidence,
  type EvolutionEvidence,
} from './evidence.js';
import {
  isTerminal,
  readEvolutionRecord,
  readEvolutionResult,
  type RuntimeEvolutionResult,
  type RuntimeEvolutionStatus,
  type RuntimeEvolutionTerminalStatus,
} from './records.js';
import type { MemoryConfig, ReflectionConfig } from './validation.js';

export interface CycleOptions {
  evidenceTime?: () => number;
  remainingOperations?: number;
  config: MemoryConfig | ReflectionConfig;
  invocation: {
    policyScopeId: string;
    stepPath: string;
    triggerPath: string;
    attempt?: string;
  };
  triggerCount?: number;
  activeRevision?: string | null;
  priorAttempts?: readonly JsonObject[];
  context: RuntimeContext;
  directory: string;
  summaryEvidence?: SummaryEvidence;
  dataset?: JsonValue;
  bindings: Readonly<Record<string, Binding>>;
  getDefinition(id: string): OperationDefinition;
  callId?(binding: string, input: JsonValue, path: string): string;
  invoke(
    binding: string,
    input: JsonValue,
    key: string,
    scope: BudgetScope,
    validateResourceEdit: NonNullable<RuntimeContext['validateResourceEdit']>,
    memory?: MemoryRuntime,
  ): Promise<JsonValue>;
}
/** Apply the same edit and evidence scope to online and standalone evolution calls. */
export function cycleInvoker(
  root: RuntimeContext,
  invoke: (
    binding: string,
    input: JsonValue,
    context: RuntimeContext,
    path: string,
  ) => Promise<JsonValue>,
): CycleOptions['invoke'] {
  return (binding, input, path, scope, validateResourceEdit, memory) =>
    invoke(
      binding,
      input,
      root.extend({
        scope,
        signal: scope.signal,
        validateResourceEdit,
        memory,
      }),
      path,
    );
}

export interface EvolutionCycle {
  identity: string;
  signal: AbortSignal;
  prior: JsonObject | null;
  assertScope(): void;
  save(status: RuntimeEvolutionStatus, data?: JsonObject): Promise<void>;
  finish(
    status: RuntimeEvolutionTerminalStatus,
    data?: JsonObject,
  ): Promise<RuntimeEvolutionResult>;
  evidence(): Promise<EvolutionEvidence>;
  invoke(
    input: JsonObject,
    validateResourceEdit: NonNullable<RuntimeContext['validateResourceEdit']>,
    memory?: MemoryRuntime,
  ): Promise<JsonValue>;
}
interface EvolutionHandler {
  submission?(identity: string): JsonObject | undefined;
  parentsMatch(record: JsonObject): boolean;
  execute(cycle: EvolutionCycle): Promise<RuntimeEvolutionResult>;
}
/** Generation and publication have independent receipts. A generation cannot activate a Strategy. */
export async function runEvolutionCycle(
  options: CycleOptions,
  kind: 'memory' | 'reflection',
  handler: EvolutionHandler,
): Promise<RuntimeEvolutionResult> {
  const { context, config, invocation } = options;
  context.signal.throwIfAborted();
  const { experimentId, facts } = context;
  const attempts = options.priorAttempts ?? [];
  for (const raw of attempts) {
    const record = readEvolutionRecord(raw);
    if (
      record.kind !== kind ||
      record.experimentId !== experimentId ||
      record.stepPath !== invocation.stepPath
    )
      throw new Error('Runtime evolution checkpoint ownership mismatch');
    if (isTerminal(record.status)) {
      const result = readEvolutionResult(
        record.result,
        string(record.evolutionId),
      );
      if (result.status !== record.status)
        throw new Error('Runtime evolution result status mismatch');
      return result;
    }
  }
  let replay: JsonObject | undefined;
  for (const record of attempts) {
    if (record.configDigest !== config.digest) continue;
    if (
      (record.status === 'prepared' || record.status === 'validated') &&
      !handler.parentsMatch(record)
    )
      continue;
    replay = record;
    break;
  }
  const identity = replay
    ? string(replay.evolutionId)
    : 'evolution-' + kind + '-' + digest({ experimentId, kind, ...invocation });
  const prior = await optionalFact(facts, 'evolution-runs', identity);
  const now = options.evidenceTime ?? Date.now;
  const startedAt = prior
    ? string(prior.startedAt)
    : new Date(now()).toISOString();
  if (prior) {
    const record = readEvolutionRecord(prior);
    if (
      record.kind !== kind ||
      record.experimentId !== experimentId ||
      record.stepPath !== invocation.stepPath ||
      record.configDigest !== config.digest
    )
      throw new Error(
        'Runtime evolution configuration or checkpoint is incompatible with this invocation',
      );
    if (isTerminal(record.status)) {
      const result = readEvolutionResult(record.result, identity);
      if (result.status !== record.status)
        throw new Error('Runtime evolution result status mismatch');
      return result;
    }
  }
  let persisted: JsonObject = prior ?? {
    evolutionId: identity,
    kind,
    experimentId,
    startedAt,
    policyScopeId: invocation.policyScopeId,
    stepPath: invocation.stepPath,
    triggerPath: invocation.triggerPath,
    ...('goal' in config
      ? {
          parentRef: options.activeRevision ?? null,
          evidenceView: config.evidenceView,
        }
      : {}),
    triggerOn: config.trigger.on,
    triggerEvery: config.trigger.every,
    ...(options.triggerCount === undefined
      ? {}
      : { triggerCount: options.triggerCount }),
    configDigest: config.digest,
  };
  const save: EvolutionCycle['save'] = async (status, data = {}) => {
    const next = { ...persisted, ...data, status };
    await persistFact(facts, 'evolution-runs', identity, next);
    persisted = next;
  };
  const failures = new Set<string>();
  const finish: EvolutionCycle['finish'] = async (status, data = {}) => {
    const result = readEvolutionResult({
      evolutionId: identity,
      status,
      reason: data.error ?? data.reason ?? status,
      revision: data.revision ?? null,
      memoryRef: data.memoryRef ?? null,
    });
    await save(status, {
      ...data,
      result,
      reason: result.reason,
      finishedAt: new Date().toISOString(),
    });
    if (status !== 'skipped')
      evolutionObserver.getStore()?.(
        {
          kind,
          evolutionId: identity,
          failed:
            status === 'rejected' &&
            (typeof data.error === 'string' || kind === 'memory'),
        },
        status === 'rejected' || status === 'submitted' ? failures : undefined,
      );
    return result;
  };
  const elapsed = now() - Date.parse(startedAt);
  if (!Number.isFinite(elapsed))
    throw new Error('Invalid persisted runtime evolution start time');
  const wall = config.budget.elapsedWallMs;
  const timeout =
    wall === undefined
      ? undefined
      : AbortSignal.timeout(Math.max(0, wall - Math.max(0, elapsed)));
  const evidenceBytes = Math.min(
    config.budget.evidenceBytes ?? Infinity,
    context.scope?.limits.evidenceBytes ?? Infinity,
  );
  const scope: BudgetScope = {
    id: identity,
    ...(wall === undefined ? {} : { deadlineAt: Date.parse(startedAt) + wall }),
    signal: timeout
      ? AbortSignal.any([context.signal, timeout])
      : context.signal,
    limits: {
      ...config.budget,
      ...(Number.isFinite(evidenceBytes) ? { evidenceBytes } : {}),
    },
  };
  const assertScope = (): void => {
    context.signal.throwIfAborted();
    if (wall !== undefined && now() - Date.parse(startedAt) >= wall)
      throw new Error('Runtime evolution local wall budget exhausted');
    scope.signal.throwIfAborted();
  };
  const cycle: EvolutionCycle = {
    identity,
    signal: scope.signal,
    prior,
    assertScope,
    save,
    finish,
    async evidence() {
      assertScope();
      const evidence = await collectEvolutionEvidence({
        context: context.extend({ scope, signal: scope.signal }),
        kind,
        observe: config.observe,
        identity,
        capturedAt: startedAt,
        maxBytes: scope.limits.evidenceBytes,
        priorRef:
          typeof persisted.evidenceViewRef === 'string'
            ? persisted.evidenceViewRef
            : undefined,
        policyScopeId: invocation.policyScopeId,
        configDigest: config.digest,
        stepPath: invocation.stepPath,
        directory: options.directory,
        summaryEvidence: options.summaryEvidence,
        dataset: options.dataset,
        view: config.evidenceView,
        window: 'evidenceWindow' in config ? config.evidenceWindow : undefined,
        isAgentBinding: (name) => {
          const binding = options.bindings[name];
          return (
            !!binding &&
            options.getDefinition(binding.plugin).contract.id ===
              'contract.agent'
          );
        },
      });
      if (!['prepared', 'validated'].includes(String(persisted.status)))
        await save('evidence-prepared', {
          evidenceViewRef: evidence.ref,
          callIds: evidence.callIds,
          ...(kind === 'reflection' &&
          evidence.includedCallIds.length > evidence.callIds.length
            ? { includedCallIds: evidence.includedCallIds }
            : {}),
        });
      return evidence;
    },
    async invoke(input, validateResourceEdit, memory) {
      assertScope();
      const key = 'evolution/' + identity,
        binding = '_' + kind;
      if (options.callId)
        await save('prepared', { callId: options.callId(binding, input, key) });
      const output = await evolutionFailures.run(failures, () =>
        options.invoke(
          binding,
          input,
          key,
          scope,
          validateResourceEdit,
          memory,
        ),
      );
      assertScope();
      return output;
    },
  };
  try {
    // A resumed cycle may already have a submission or a publication receipt.
    // Only preflight a new review. The ledger still checks every nested call.
    const minimum = typeof config.config.agentRef === 'string' ? 2 : 1;
    if (!prior && (options.remainingOperations ?? Infinity) < minimum)
      return finish('skipped', {
        reason: 'Insufficient operation budget for review',
      });
    if (!prior) await save('started');
    const priorSubmission = handler.submission?.(identity);
    if (priorSubmission) return finish('submitted', priorSubmission);
    return await handler.execute(cycle);
  } catch (error) {
    if (error instanceof PersistenceError) throw error;
    const submission = handler.submission?.(identity);
    const submitted = submission
      ? await finish('submitted', {
          ...submission,
          reason: 'Strategy submitted before the Reflection call ended',
        })
      : undefined;
    context.signal.throwIfAborted();
    if (
      error instanceof ExperimentBudgetExceeded &&
      error.metric === 'operations'
    )
      return submitted ?? finish('skipped', { reason: error.message });
    if (error instanceof ExperimentBudgetExceeded) throw error;
    return submitted ?? finish('rejected', { error: errorText(error) });
  }
}
