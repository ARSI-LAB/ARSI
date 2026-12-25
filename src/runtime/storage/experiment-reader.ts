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

import type { JsonObject } from '../../contracts/index.js';
import { string } from '../../shared/json.js';
import { safeId } from './index.js';
import type { JournalReader, ObservationStore } from './experiments.js';
import { missingRecord, type HistoryIndex } from './history.js';

type Collection = 'candidates' | 'measurements';

/** Join the publication edge without changing the immutable Measurement payload. */
export async function publishedMeasurement(
  journal: JournalReader,
  index: HistoryIndex,
  ref: string,
): Promise<JsonObject> {
  const value = await journal.published(index, 'measurements', ref);
  const attemptId = index.objects.get('measurements')?.get(ref)?.attemptId;
  return typeof attemptId === 'string' ? { ...value, attemptId } : value;
}

export interface PublishedRows {
  headers: JsonObject[];
  load(header: JsonObject): Promise<JsonObject>;
}

/** Only this adapter chooses between indexed journal projections and owned SDK facts. */
export class ExperimentReader {
  readonly journal?: JournalReader;
  private readonly facts: ObservationStore;
  constructor(
    store: ObservationStore,
    readonly id: string,
  ) {
    this.journal = store.forExperiment?.(safeId(id));
    this.facts = this.journal ?? store;
  }
  async read(kind: string, key: string): Promise<JsonObject> {
    safeId(key);
    if (kind === 'measurements' && this.journal)
      return publishedMeasurement(
        this.journal,
        await this.journal.index(),
        key,
      );
    return this.facts.read(kind, key);
  }
  overview(full: boolean): Promise<JsonObject> {
    return !full && this.journal
      ? this.journal.overview()
      : this.read('experiments', this.id);
  }
  async *scan(kind: string): AsyncGenerator<JsonObject> {
    const entries = this.facts.scan
      ? this.facts.scan(kind)
      : await this.facts.list(kind);
    for await (const entry of entries)
      if (entry.experimentId === this.id) yield entry;
  }
  async *compact(kind: 'calls' | 'evolution-runs'): AsyncGenerator<JsonObject> {
    if (!this.journal) return yield* this.scan(kind);
    const index = await this.journal.index();
    yield* (kind === 'calls' ? index.calls : index.runs).values();
  }
  async objects(kind: Collection, candidate?: string): Promise<PublishedRows> {
    const journal = this.journal;
    if (journal) {
      const index = await journal.index();
      const events = index.objects.get(kind);
      const headers = candidate
        ? (index.measurements.get(candidate) ?? []).map(
            (ref) => events!.get(ref)!,
          )
        : [...(events?.values() ?? [])];
      return {
        headers,
        load: (row) =>
          kind === 'measurements'
            ? publishedMeasurement(journal, index, string(row.ref))
            : journal.published(index, kind, string(row.ref)),
      };
    }
    const headers: JsonObject[] = [];
    for await (const row of this.scan(kind))
      if (!candidate || row.candidateRef === candidate) headers.push(row);
    return { headers, load: async (row) => row };
  }
  async attempts(callId: string): Promise<
    {
      receipt: JsonObject;
      attemptId: string;
      retryOf: string | null;
      parentAttemptId: string | null;
      ownerAttemptId: string;
      reusedByAttemptIds?: string[];
    }[]
  > {
    safeId(callId);
    if (!this.journal)
      throw new Error('Call history requires experiment file storage');
    const index = await this.journal.index();
    const ids = index.attemptsByCall.get(callId);
    if (!ids) throw missingRecord('Call not found in experiment');
    const resolveOwners = (attemptId: string) => {
      // Resolve both the original parent and any reuse edges through nested Agents.
      const pending = new Set([attemptId]);
      const owners = new Set<string>();
      for (const start of pending) {
        let current = start;
        const seen = new Set<string>();
        while (index.attempts.get(current)?.contractId === 'contract.agent') {
          if (seen.has(current)) throw new Error('Cyclic Agent ownership');
          seen.add(current);
          for (const target of index.reusedBy.get(current) ?? [])
            pending.add(target);
          const parent = index.parents.get(current);
          if (!parent) break;
          current = parent;
        }
        owners.add(current);
      }
      const [ownerAttemptId, ...reusedByAttemptIds] = owners;
      return {
        ownerAttemptId,
        ...(reusedByAttemptIds.length ? { reusedByAttemptIds } : {}),
      };
    };
    return ids.map((attemptId, i) => ({
      ...resolveOwners(attemptId),
      receipt: index.attempts.get(attemptId)!,
      attemptId,
      retryOf: ids[i - 1] ?? null,
      parentAttemptId: index.parents.get(attemptId) ?? null,
    }));
  }
  /** Sealed replay owns the outcome, but the original attempt owns the recorded session. */
  async traceSource(callId: string, attemptId?: string): Promise<JsonObject> {
    const receipt = await this.call(callId, attemptId);
    return typeof receipt.traceAttemptId === 'string'
      ? this.call(callId, receipt.traceAttemptId)
      : receipt;
  }
  async call(callId: string, attemptId?: string): Promise<JsonObject> {
    safeId(callId);
    if (attemptId !== undefined) {
      if (!this.journal) throw missingRecord('call attempt');
      return this.journal.attempt(callId, attemptId);
    }
    const receipt = await this.read('calls', callId);
    if (receipt.experimentId !== this.id || receipt.callId !== callId)
      throw missingRecord('Call not found in experiment');
    return receipt;
  }
}

export interface Lineage {
  attempts: HistoryIndex['attempts'];
  parents: HistoryIndex['parents'];
  creators(ref: string): string[];
  recorded: boolean;
}

export function recordedLineage(index: HistoryIndex): Lineage {
  return {
    attempts: index.attempts,
    parents: index.parents,
    recorded: true,
    creators(ref) {
      const id = index.objects.get('candidates')?.get(ref)?.attemptId;
      return typeof id === 'string' ? [id] : [];
    },
  };
}

/** A snapshot-only SDK store has no publication edges. Infer possible origins
 * from compact outputs only, without claiming a recorded creator. */
export function snapshotLineage(calls: JsonObject[]): Lineage {
  const attempts = new Map<string, JsonObject>();
  const parents = new Map<string, string>();
  const creators = new Map<string, string[]>();
  for (const call of [...calls].sort(compareCalls)) {
    const id = string(call.callId);
    attempts.set(id, call);
    if (typeof call.parentCallId === 'string')
      parents.set(id, call.parentCallId);
    const output = call.output;
    if (!output || typeof output !== 'object' || Array.isArray(output))
      continue;
    const batch = Array.isArray(output.candidateRefs)
      ? output.candidateRefs
      : [];
    for (const ref of [
      ...batch,
      output.candidateRef,
      output.initialCandidateRef,
    ]) {
      if (typeof ref !== 'string') continue;
      const ids = creators.get(ref) ?? [];
      ids.push(id);
      creators.set(ref, ids);
    }
  }
  return {
    attempts,
    parents,
    recorded: false,
    creators: (ref) => creators.get(ref) ?? [],
  };
}

export function compareCalls(a: JsonObject, b: JsonObject): number {
  return (
    String(a.startedAt ?? '').localeCompare(String(b.startedAt ?? '')) ||
    string(a.callId).localeCompare(string(b.callId))
  );
}
