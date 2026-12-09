import { AsyncLocalStorage } from 'node:async_hooks';
import { once } from 'node:events';
import type { JsonObject } from '../../contracts/index.js';
import { ExperimentBudgetExceeded } from '../manager/budget.js';
import type {
  CallFailedEvent,
  CallUnknownEvent,
  EvolutionRejectedEvent,
  ExperimentFinishedEvent,
} from '../../contracts/runtime/events.js';

import type { ManagedEvents } from '../services/events.js';

export interface WatchdogAttempt {
  dispatch: WatchdogDispatch;
  prepare(signal: AbortSignal): Promise<JsonObject>;
  business(): void;
  terminal(status: ExperimentFinishedEvent['status']): void;
}

type ProblemEvent = CallFailedEvent | CallUnknownEvent | EvolutionRejectedEvent;

function incidentEvidence(
  events: ProblemEvent[],
  terminal?: { detail: string; budgetMetric?: string },
): JsonObject {
  const calls = events
    .filter((event) => 'callId' in event)
    .map(({ callId, parentCallId, bindingId, path, status }) => ({
      callId,
      parentCallId,
      bindingId,
      path,
      status,
    }));
  const evolutions = events
    .filter((event) => 'evolutionId' in event)
    .map(({ evolutionId, kind, stepPath }) => ({
      evolutionId,
      kind,
      stepPath,
    }));
  return {
    trigger:
      !events.length || terminal?.budgetMetric
        ? 'experiment-failed'
        : calls.some((call) => call.status === 'unknown')
          ? 'call-unknown'
          : evolutions.length
            ? 'evolution-rejected'
            : 'call-failed',
    detail: [
      ...(terminal ? [terminal.detail] : []),
      ...(terminal?.budgetMetric
        ? ['Budget exhausted: ' + terminal.budgetMetric]
        : []),
      ...calls.map(
        (call) => call.bindingId + ' at ' + call.path + ': ' + call.status,
      ),
      ...evolutions.map(
        (event) => event.kind + ' at ' + event.stepPath + ': rejected',
      ),
    ].join('\n'),
    calls,
    evolutions,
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
    scope.event.on('rsi/evolution-rejected', observe);
    scope.event.on('rsi/experiment-finished', ({ status }) => terminal(status));
    events.activate(scope);
  }

  observe(event: ProblemEvent): void {
    this.pending.set(
      'callId' in event ? event.callId : event.evolutionId,
      event,
    );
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
    const evidence = incidentEvidence([...this.pending.values()], {
      detail,
      budgetMetric,
    });
    this.pending.clear();
    await this.inspect(evidence, false, signal);
  }

  independent<T>(notify: () => T): T {
    return this.owner.exit(notify);
  }

  async run<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
    if (!this.owner.getStore()?.active)
      while (this.pending.size || this.disposition) await this.check(signal);
    signal.throwIfAborted();
    const owner = { active: true };
    this.active++;
    try {
      return await this.owner.run(owner, operation);
    } finally {
      owner.active = false;
      if (--this.active === 0) this.idle.dispatchEvent(new Event('idle'));
    }
  }

  async check(signal: AbortSignal): Promise<void> {
    if (!this.pending.size && !this.disposition) return;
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
    if (!this.disposition && this.pending.size) {
      const events = [...this.pending.values()];
      this.pending.clear();
      // Keep a rejected decision latched until this worker exits.
      this.disposition = this.inspect(
        incidentEvidence(events),
        true,
        signal,
      ).then(() => {
        this.disposition = undefined;
      });
    }
    await this.disposition;
  }
}
