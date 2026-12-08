import type { JsonObject } from '../../contracts/index.js';
import type {
  CallFailedEvent,
  CallUnknownEvent,
  EvolutionRejectedEvent,
} from '../../contracts/runtime/events.js';

export type ProblemEvent =
  | CallFailedEvent
  | CallUnknownEvent
  | EvolutionRejectedEvent;

function incidentEvidence(events: ProblemEvent[]): JsonObject {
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
    trigger: calls.some((call) => call.status === 'unknown')
      ? 'call-unknown'
      : evolutions.length
        ? 'evolution-rejected'
        : 'call-failed',
    detail: [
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
  };
}

/** Observe failures immediately. Wait for admitted calls to finish their fallback
 * and checkpoint before letting another independent unit start. */
export class WatchdogDispatch {
  private readonly pending = new Map<string, ProblemEvent>();
  private readonly active = new Set<Promise<unknown>>();
  private disposition?: Promise<void>;

  constructor(
    private readonly inspect: (
      evidence: JsonObject,
      canContinue: boolean,
      signal: AbortSignal,
    ) => Promise<void>,
  ) {}

  observe(event: ProblemEvent): void {
    this.pending.set(
      'callId' in event ? event.callId : event.evolutionId,
      event,
    );
  }

  async failed(detail: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (this.pending.size || this.disposition) await this.check(false, signal);
    else
      await this.inspect(
        { trigger: 'experiment-failed', detail },
        false,
        signal,
      );
  }

  async run<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
    while (this.pending.size || this.disposition)
      await this.check(true, signal);
    signal.throwIfAborted();
    const job = operation();
    this.active.add(job);
    try {
      return await job;
    } finally {
      this.active.delete(job);
    }
  }

  async check(canContinue: boolean, signal: AbortSignal): Promise<void> {
    if (!this.pending.size && !this.disposition) return;
    if (canContinue) await Promise.allSettled([...this.active]);
    signal.throwIfAborted();
    if (!this.disposition && this.pending.size) {
      const events = [...this.pending.values()];
      this.pending.clear();
      // Keep a rejected decision latched until this worker exits.
      this.disposition = this.inspect(
        incidentEvidence(events),
        canContinue,
        signal,
      ).then(() => {
        this.disposition = undefined;
      });
    }
    await this.disposition;
  }
}
