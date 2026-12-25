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
  parseUpdates,
  readObservation,
  type CandidateSummary,
  type CallSummary,
  type MeasurementSummary,
  type Page,
} from './observation-client.js';
import { QueryCache } from './query-cache.js';

export interface ExperimentRecords {
  candidateError?: string;
  measurementError?: string;
  seq: number | null;
  calls: Page<CallSummary>;
  measurements: Page<MeasurementSummary>;
  candidates: Page<CandidateSummary>;
}

export const experimentRecords = new QueryCache<ExperimentRecords>(8);

function page<T>(items: T[]): Page<T> {
  return { items, total: items.length, nextOffset: null };
}

/** Publish one consistent refresh after consuming the initial committed range.
 * A poll that arrives during another page load cannot advance this cursor. */
export async function loadRecords(
  path: string,
  previous: ExperimentRecords | undefined,
  signal: AbortSignal,
  force = false,
): Promise<ExperimentRecords> {
  const after = force ? undefined : previous?.seq;
  let candidateError: string | undefined;
  let measurementError: string | undefined;
  const base = after == null ? undefined : previous;
  let seq: number | null | undefined;
  let offset = 0;
  const calls = new Map<string, CallSummary>(),
    measurements = new Map<string, MeasurementSummary>(),
    candidates = new Map<string, CandidateSummary>();
  for (;;) {
    signal.throwIfAborted();
    const query = new URLSearchParams({ offset: String(offset), limit: '500' });
    if (after != null) query.set('after', String(after));
    if (seq != null) query.set('seq', String(seq));
    const batch = await readObservation(
      path + (base ? '/changes?' : '/snapshot?') + query,
      parseUpdates,
      signal,
    );
    if (
      (seq !== undefined && batch.seq !== seq) ||
      (after != null && (batch.seq === null || batch.seq < after)) ||
      (batch.nextOffset !== null && batch.nextOffset <= offset)
    )
      throw new Error('Invalid experiment records cursor');
    if (batch.candidateError)
      candidateError = [candidateError, batch.candidateError]
        .filter(Boolean)
        .join('\n');
    if (batch.measurementError)
      measurementError = [measurementError, batch.measurementError]
        .filter(Boolean)
        .join('\n');
    seq = batch.seq;
    if (base && after === seq) return base;
    for (const item of batch.calls) calls.set(item.callId, item);
    for (const item of batch.candidates) candidates.set(item.ref, item);
    for (const item of batch.measurements) measurements.set(item.ref, item);
    if (batch.nextOffset === null) break;
    offset = batch.nextOffset;
  }
  function merge<T>(
    old: Page<T> | undefined,
    changed: Map<string, T>,
    id: (value: T) => string,
    compare: (a: T, b: T) => number,
  ): Page<T> {
    if (!changed.size && old) return old;
    const updates = [...changed.values()].sort(compare);
    if (!old?.items.length) return page(updates);
    const items: T[] = [];
    let next = 0;
    for (const value of old.items) {
      if (changed.has(id(value))) continue;
      while (next < updates.length && compare(updates[next], value) < 0)
        items.push(updates[next++]);
      items.push(value);
    }
    return page(items.concat(updates.slice(next)));
  }
  return {
    // Never advance a reusable cursor past records we could not read.
    seq: candidateError || measurementError ? null : seq,
    ...(candidateError ? { candidateError } : {}),
    ...(measurementError ? { measurementError } : {}),
    calls: merge(
      base?.calls,
      calls,
      (c) => c.callId,
      (a, b) =>
        (a.startedAt ?? '').localeCompare(b.startedAt ?? '') ||
        a.callId.localeCompare(b.callId),
    ),
    candidates: merge(
      base?.candidates,
      candidates,
      (c) => c.ref,
      (a, b) => a.ref.localeCompare(b.ref),
    ),
    measurements: merge(
      base?.measurements,
      measurements,
      (m) => m.ref,
      (a, b) =>
        (a.startedAt ?? '').localeCompare(b.startedAt ?? '') ||
        a.ref.localeCompare(b.ref),
    ),
  };
}
