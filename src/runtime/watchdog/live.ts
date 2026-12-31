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
  evolutionFailures,
  evolutionObserver,
  type EvolutionOutcome,
} from '../evolution/health.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  taskFailureObserver,
  type TaskFailure,
} from '../../shared/task-failure.js';
import { once } from 'node:events';
import type { JsonObject } from '../../contracts/index.js';
import { ExperimentBudgetExceeded } from '../manager/budget.js';
import type {
  CallFailedEvent,
  CallUnknownEvent,
  ExperimentFinishedEvent,
} from '../../contracts/runtime/events.js';

import type { ManagedEvents } from '../services/events.js';

export interface WatchdogAttempt {
  dispatch: WatchdogDispatch;
  instructions: string;
  prepare(signal: AbortSignal): Promise<JsonObject>;
  business(): void;
  handoff?(active: boolean, cleanupMs?: number): Promise<void>;
  terminal(status: ExperimentFinishedEvent['status']): void;
}

type ProblemEvent = CallFailedEvent | CallUnknownEvent;

function incidentEvidence(
  events: ProblemEvent[],
  tasks: TaskFailure[],
  failures: EvolutionOutcome[],
  terminal?: { detail: string; budgetMetric?: string },
): JsonObject {
  const calls = events.map(
    ({ callId, parentCallId, bindingId, path, status }) => ({
      callId,
      parentCallId,
      bindingId,
      path,
      status,
    }),
  );
  return {
    trigger:
      !terminal && !events.length && !tasks.length && failures.length
        ? 'evolution-failed'
        : !terminal && !events.length && tasks.length
          ? 'task-failed'
          : !events.length || terminal?.budgetMetric
            ? 'experiment-failed'
            : calls.some((call) => call.status === 'unknown')
              ? 'call-unknown'
              : 'call-failed',
    detail: [
      ...(terminal ? [terminal.detail] : []),
      ...(terminal?.budgetMetric
        ? ['Budget exhausted: ' + terminal.budgetMetric]
        : []),
      ...failures.map(
        (f) =>
          f.kind + ' failed in two consecutive runs, latest ' + f.evolutionId,
      ),
      ...tasks.map((t) => t.bindingId + ' ' + t.unitId + ': ' + t.status),
      ...calls.map(
        (call) => call.bindingId + ' at ' + call.path + ': ' + call.status,
      ),
    ].join('\n'),
    calls,
    ...(failures.length && { evolutionFailures: failures }),
    ...(tasks.length && { taskFailures: tasks }),
    interruptedCalls: calls.map((call) => call.callId),
    ...(terminal?.budgetMetric && {
      stopReason: 'budget-exhausted',
      budgetMetric: terminal.budgetMetric,
    }),
  };
}

/** Observe failures immediately. Wait for admitted calls to finish their fallback
 * and checkpoint before letting another independent unit start. */
export class WatchdogDispatch {
  private readonly pending = new Map<string, ProblemEvent>();
  private tasks: TaskFailure[] = [];
  private failures: EvolutionOutcome[] = [];
  private readonly precedingFailure = new Set<string>();
  private active = 0;
  private readonly idle = new EventTarget();
  private readonly owner = new AsyncLocalStorage<{ active: boolean }>();
  private disposition?: Promise<void>;

  constructor(
    private readonly inspect: (
      evidence: JsonObject,
      canContinue: boolean,
      signal: AbortSignal,
    ) => Promise<void>,
  ) {}

  subscribe(
    events: ManagedEvents,
    terminal: WatchdogAttempt['terminal'],
  ): void {
    const scope = events.prepare('_watchdog');
    const observe = this.observe.bind(this);
    scope.event.on('rsi/call-failed', observe);
    scope.event.on('rsi/call-unknown', observe);
    scope.event.on('rsi/experiment-finished', ({ status }) => terminal(status));
    events.activate(scope);
  }

  observe(event: ProblemEvent): void {
    if (event.status === 'failed')
      evolutionFailures.getStore()?.add(event.callId);
    this.pending.set(event.callId, event);
  }

  async failed(
    detail: string,
    signal: AbortSignal,
    budgetMetric?: string,
  ): Promise<void> {
    signal.throwIfAborted();
    try {
      await this.disposition;
    } catch (error) {
      // A committed retry/blocked decision still owns the worker. Only an
      // interrupted diagnosis can be superseded by the terminal budget failure.
      if (
        !(
          error instanceof ExperimentBudgetExceeded &&
          error.metric === budgetMetric
        )
      )
        throw error;
    }
    signal.throwIfAborted();
    const evidence = incidentEvidence(
      [...this.pending.values()],
      this.tasks.splice(0),
      this.failures.splice(0),
      {
        detail,
        budgetMetric,
      },
    );
    this.pending.clear();
    await this.inspect(evidence, false, signal);
  }

  independent<T>(notify: () => T): T {
    return evolutionFailures.exit(() => this.owner.exit(notify));
  }

  async run<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
    if (!this.owner.getStore()?.active)
      while (
        this.failures.length ||
        this.tasks.length ||
        this.pending.size ||
        this.disposition
      )
        await this.check(signal);
    signal.throwIfAborted();
    const owner = { active: true };
    this.active++;
    try {
      return await evolutionObserver.run(
        (outcome, handled) => {
          if (!owner.active) return;
          // Leave escaping errors and unknown receipts pending for ordinary recovery.
          for (const id of handled ?? [])
            if (this.pending.get(id)?.status === 'failed')
              this.pending.delete(id);
          if (!outcome.failed) this.precedingFailure.delete(outcome.kind);
          else if (this.precedingFailure.has(outcome.kind)) {
            this.failures.push(outcome);
            this.precedingFailure.delete(outcome.kind);
          } else this.precedingFailure.add(outcome.kind);
        },
        () =>
          this.owner.run(owner, () =>
            taskFailureObserver.run((failure) => {
              if (owner.active) this.tasks.push(failure);
            }, operation),
          ),
      );
    } finally {
      owner.active = false;
      if (--this.active === 0) this.idle.dispatchEvent(new Event('idle'));
    }
  }

  async check(signal: AbortSignal): Promise<void> {
    if (
      !this.failures.length &&
      !this.tasks.length &&
      !this.pending.size &&
      !this.disposition
    )
      return;
    // Descendants may be admitted while their parent is draining.
    if (this.active) {
      try {
        await once(this.idle, 'idle', { signal });
      } catch (error) {
        signal.throwIfAborted();
        throw error;
      }
    }
    signal.throwIfAborted();
    if (
      !this.disposition &&
      (this.failures.length || this.tasks.length || this.pending.size)
    ) {
      const events = [...this.pending.values()];
      this.pending.clear();
      // Keep a rejected decision latched until this worker exits.
      this.disposition = this.inspect(
        incidentEvidence(events, this.tasks.splice(0), this.failures.splice(0)),
        true,
        signal,
      ).then(() => {
        this.disposition = undefined;
      });
    }
    await this.disposition;
  }
}
