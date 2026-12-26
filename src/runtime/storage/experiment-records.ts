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
  FactStore,
  JsonObject,
  JsonValue,
} from '../../contracts/index.js';
import { collectSecrets, redactText } from '../../shared/secrets.js';
import { errorText } from '../../shared/errors.js';
import { string } from '../../shared/json.js';
import { optionalFact } from '../../shared/optional-fact.js';
import { persistFact, PersistenceError } from './persistence-error.js';
import type { HistoryIndex } from './history.js';

export type CallOutcome = JsonObject &
  (
    | { status: 'succeeded'; output: JsonValue }
    | { status: 'failed' | 'cancelled' | 'unknown'; error: string }
  );
export interface OperationCharge {
  scope?: string;
  counters: JsonObject;
}
export type AttemptWrite =
  | { type: 'attempt.started'; operation?: OperationCharge }
  | { type: 'attempt.updated' | 'attempt.finished'; patch: JsonObject };

export interface RuntimeFactStore extends FactStore {
  /** An admitted attempt and its optional operation debit must commit together. */
  commitAttempt?(receipt: JsonObject, change: AttemptWrite): Promise<void>;
}
export interface ScopedStore extends RuntimeFactStore {
  reuseAgent?(receipt: JsonObject, parentAttemptId: string): Promise<void>;
  publishCandidate?(candidate: JsonObject, callId: string): Promise<void>;
  recordMeasurement?(measurement: JsonObject, itemCount: number): Promise<void>;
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
  // A nested failure may propagate to a parent call and the terminal experiment record.
  private readonly inputSecrets = new Set<string>();

  constructor(
    readonly id: string,
    readonly store: ScopedStore,
  ) {}

  describeError(error: unknown): string {
    return redactText(
      errorText(error),
      [...this.inputSecrets].sort((a, b) => b.length - a.length),
    );
  }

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

  async startCall(
    receipt: JsonObject,
    operation?: OperationCharge,
    prior?: JsonObject,
  ): Promise<void> {
    collectSecrets(receipt.input, this.inputSecrets);
    if (prior && !this.store.index)
      await persistFact(
        this.store,
        'call-attempts',
        string(receipt.recoveredFrom),
        prior,
      );
    return this.attempt(receipt, { type: 'attempt.started', operation });
  }

  async reuseAgent(
    receipt: JsonObject,
    parentAttemptId: string,
  ): Promise<void> {
    try {
      await this.store.reuseAgent?.(receipt, parentAttemptId);
    } catch (error) {
      throw new PersistenceError(error);
    }
  }

  confirmRevisionDelivery(receipt: JsonObject): Promise<void> {
    return this.attempt(receipt, {
      type: 'attempt.updated',
      patch: { revisionDelivered: true },
    });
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
    try {
      if (this.store.commitAttempt)
        return await this.store.commitAttempt(receipt, attempt);
      if (attempt.type === 'attempt.started' && attempt.operation)
        throw new Error(
          'Executing calls requires an atomic commitAttempt store',
        );
      const value =
        attempt.type === 'attempt.started'
          ? receipt
          : { ...receipt, ...attempt.patch };
      await this.store.write('calls', string(receipt.callId), value);
    } catch (error) {
      throw new PersistenceError(error);
    }
  }

  candidate(ref: string): Promise<JsonObject> {
    return this.store.read('candidates', ref);
  }

  publishCandidate(candidate: JsonObject, callId: string): Promise<void> {
    return this.store.publishCandidate
      ? this.store.publishCandidate(candidate, callId)
      : this.store.write('candidates', string(candidate.ref), candidate);
  }

  measurement(ref: string): Promise<JsonObject> {
    return this.store.read('measurements', ref);
  }

  recordMeasurement(measurement: JsonObject, itemCount: number): Promise<void> {
    return this.store.recordMeasurement
      ? this.store.recordMeasurement(measurement, itemCount)
      : this.store.write('measurements', string(measurement.ref), measurement);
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
