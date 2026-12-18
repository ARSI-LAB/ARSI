import type {
  FactStore,
  JsonObject,
  JsonValue,
} from '../../contracts/index.js';
import { string } from '../../shared/json.js';
import { optionalFact } from '../../shared/optional-fact.js';
import { persistFact, PersistenceError } from './persistence-error.js';
import type { HistoryIndex } from './history.js';

export type CallOutcome = JsonObject &
  (
    | { status: 'succeeded'; output: JsonValue }
    | { status: 'failed' | 'cancelled' | 'unknown'; error: string }
  );
export type AttemptWrite =
  | { type: 'attempt.started' }
  | { type: 'attempt.updated' | 'attempt.finished'; patch: JsonObject };
export interface PublicationDetails {
  callId?: string;
  itemCount?: number;
  attempt?: AttemptWrite;
}

/** Plain SDK stores persist complete receipts. Journal stores consume the explicit
 * transition and record only the fields supplied by its owner. */
export interface ScopedStore extends FactStore {
  write(
    kind: string,
    key: string,
    value: JsonObject,
    details?: PublicationDetails,
  ): Promise<void>;
  assertNew?(): Promise<void>;
  index?(): Promise<HistoryIndex>;
  charge?(
    metric: string,
    amount: number,
    callId: string,
    scope?: string,
    attemptId?: string,
  ): Promise<void>;
}

export class ExperimentRecords {
  constructor(
    readonly id: string,
    readonly store: ScopedStore,
  ) {}

  definition(): Promise<JsonObject> {
    return this.store.read('definitions', this.id);
  }

  usage(): Promise<JsonObject> {
    return this.store.read('budgets', this.id);
  }

  async assertNew(): Promise<void> {
    if (this.store.assertNew) return this.store.assertNew();
    if (await optionalFact(this.store, 'experiments', this.id))
      throw new Error('Experiment already exists; use --resume');
  }

  async lockDefinition(
    value: JsonObject,
    previous?: { ref: string; value: JsonObject },
  ): Promise<void> {
    if (previous && !this.store.index)
      await this.store.write(
        'definition-attempts',
        previous.ref,
        previous.value,
      );
    await this.store.write('definitions', this.id, value);
  }

  saveExperiment(value: JsonObject): Promise<void> {
    return this.store.write('experiments', this.id, value);
  }

  call(id: string): Promise<JsonObject | null> {
    return optionalFact(this.store, 'calls', id);
  }

  archiveCall(ref: string, receipt: JsonObject): Promise<void> {
    return persistFact(this.store, 'call-attempts', ref, receipt);
  }

  startCall(receipt: JsonObject): Promise<void> {
    return this.attempt(receipt, { type: 'attempt.started' });
  }

  updateCallMetadata(receipt: JsonObject, metadata: JsonObject): Promise<void> {
    return this.attempt(receipt, {
      type: 'attempt.updated',
      patch: { metadata },
    });
  }

  finishCall(receipt: JsonObject, outcome: CallOutcome): Promise<void> {
    return this.attempt(receipt, { type: 'attempt.finished', patch: outcome });
  }

  private async attempt(
    receipt: JsonObject,
    attempt: AttemptWrite,
  ): Promise<void> {
    const value =
      attempt.type === 'attempt.started'
        ? receipt
        : { ...receipt, ...attempt.patch };
    try {
      await this.store.write('calls', string(receipt.callId), value, {
        attempt,
      });
    } catch (error) {
      throw new PersistenceError(error);
    }
  }

  candidate(ref: string): Promise<JsonObject> {
    return this.store.read('candidates', ref);
  }

  publishCandidate(candidate: JsonObject, callId: string): Promise<void> {
    return this.store.write('candidates', string(candidate.ref), candidate, {
      callId,
    });
  }

  measurement(ref: string): Promise<JsonObject> {
    return this.store.read('measurements', ref);
  }

  recordMeasurement(measurement: JsonObject, itemCount: number): Promise<void> {
    return this.store.write(
      'measurements',
      string(measurement.ref),
      measurement,
      { itemCount },
    );
  }

  recordUsage(
    metric: string,
    amount: number,
    callId: string,
    scope: string | undefined,
    attempt: string,
    counters: JsonObject,
  ): Promise<void> {
    return this.store.charge
      ? this.store.charge(metric, amount, callId, scope, attempt)
      : this.store.write('budgets', this.id, counters);
  }
}
