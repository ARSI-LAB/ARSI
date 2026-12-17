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
  seq: number;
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
): Promise<ExperimentRecords> {
  let seq = previous?.seq ?? 0;
  let target: number | undefined;
  const calls = new Map<string, CallSummary>(),
    measurements = new Map<string, MeasurementSummary>(),
    candidates = new Map<string, CandidateSummary>();
  do {
    signal.throwIfAborted();
    const batch = await readObservation(
      path + '/changes?after=' + seq + '&limit=500',
      parseUpdates,
      signal,
    );
    if (
      batch.after !== seq ||
      batch.through < seq ||
      batch.through > batch.committedSeq ||
      batch.committedSeq < (target ?? 0) ||
      (batch.through === seq && batch.committedSeq !== seq)
    )
      throw new Error('Invalid history cursor');
    if (previous && previous.seq === batch.committedSeq) return previous;
    target ??= batch.committedSeq;
    for (const item of batch.calls) calls.set(item.callId, item);
    for (const item of batch.candidates) candidates.set(item.ref, item);
    for (const item of batch.measurements) measurements.set(item.ref, item);
    seq = batch.through;
  } while (seq < target);
  function merge<T>(
    old: Page<T> | undefined,
    changed: Map<string, T>,
    id: (value: T) => string,
    compare: (a: T, b: T) => number,
  ): Page<T> {
    if (!changed.size && old) return old;
    for (const value of old?.items ?? [])
      if (!changed.has(id(value))) changed.set(id(value), value);
    return page([...changed.values()].sort(compare));
  }
  return {
    seq,
    calls: merge(
      previous?.calls,
      calls,
      (c) => c.callId,
      (a, b) =>
        (a.startedAt ?? '').localeCompare(b.startedAt ?? '') ||
        a.callId.localeCompare(b.callId),
    ),
    candidates: merge(
      previous?.candidates,
      candidates,
      (c) => c.ref,
      (a, b) => a.ref.localeCompare(b.ref),
    ),
    measurements: merge(
      previous?.measurements,
      measurements,
      (m) => m.ref,
      (a, b) =>
        (a.startedAt ?? '').localeCompare(b.startedAt ?? '') ||
        a.ref.localeCompare(b.ref),
    ),
  };
}
