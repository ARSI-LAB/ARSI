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

import type { JsonObject, RuntimeContext } from '../../contracts/index.js';
import type {
  StrategyArtifacts,
  StrategyFacts,
  StrategyFactFilters,
  StrategyFactKind,
} from '../../contracts/operation.js';
import { digest, json, object, string, strings } from '../../shared/json.js';
import { optionalFact } from '../../shared/optional-fact.js';
import { memoryProjection } from '../evolution/memory-visibility.js';
import { restrictDerivedObservations } from '../evolution/provenance.js';
import type { ExperimentRecords } from '../storage/experiment-records.js';

interface VisibleRecords {
  calls: Map<string, JsonObject>;
  candidates: Map<string, string>;
}

/** Bind direct lookups and file access to the same set of delivered ancestors. */
export function createStrategyView(
  ctx: RuntimeContext,
  delivered: () => readonly string[],
  dataset: JsonObject | undefined,
  records: ExperimentRecords,
): { facts: StrategyFacts; artifacts: StrategyArtifacts } {
  const { store, id } = records;
  if (ctx.experimentId !== id)
    throw new Error('Strategy facts belong to another experiment');
  const scan = (kind: StrategyFactKind) =>
    store.scan ? store.scan(kind) : store.list(kind);
  const visible = async (): Promise<VisibleRecords> => {
    ctx.signal.throwIfAborted();
    const paths = new Set(delivered());
    const all = new Map<string, JsonObject>();
    const excluded = new Set<string>();
    for await (const call of await scan('calls')) {
      if (call.experimentId !== id) continue;
      const key = string(call.callId);
      all.set(key, call);
      if (
        call.status === 'running' ||
        call.status === 'unknown' ||
        call.bindingId === '_official' ||
        call.bindingId === '_reflection' ||
        call.bindingId === '_memory'
      )
        excluded.add(key);
    }
    const selected = (call: JsonObject) =>
      typeof call.path === 'string' && paths.has(call.path);
    await restrictDerivedObservations(
      { context: ctx, dataset, kind: 'memory', view: 'training' },
      [...all.values()],
      excluded,
      selected,
    );
    const calls = new Map<string, JsonObject>();
    // A nested operation is visible only after the owning root has delivered.
    for (const [key, call] of all) {
      const seen = new Set<string>();
      let owner: JsonObject | undefined = call;
      while (owner) {
        const ownerId = string(owner.callId);
        if (excluded.has(ownerId) || seen.has(ownerId)) break;
        seen.add(ownerId);
        if (owner.parentCallId === 'root') {
          if (selected(owner)) calls.set(key, call);
          break;
        }
        owner = all.get(String(owner.parentCallId));
      }
    }
    const candidates = new Map<string, string>();
    const index = await store.index?.();
    if (index) {
      for (const [ref, event] of index.objects.get('candidates') ?? []) {
        const producer = index.attempts.get(String(event.attemptId))?.callId;
        if (typeof producer === 'string' && calls.has(producer))
          candidates.set(ref, producer);
      }
    } else {
      // Plain FactStore implementations have no publication index. Link only
      // verified Application outputs, never arbitrary references in plugin input.
      for (const [key, call] of calls) {
        if (call.bindingId !== '_application' || call.status !== 'succeeded')
          continue;
        const out = object(call.output);
        const ref = out.candidateRef ?? out.initialCandidateRef;
        if (typeof ref === 'string') candidates.set(ref, key);
      }
    }
    return { calls, candidates };
  };
  function owner(
    scope: VisibleRecords,
    kind: StrategyFactKind,
    row: JsonObject,
  ): JsonObject | undefined {
    if (row.experimentId !== id) return;
    if (kind === 'candidates')
      return scope.calls.get(scope.candidates.get(String(row.ref)) ?? '');
    if (kind === 'measurements' || kind === 'calls')
      return scope.calls.get(String(row.callId));
  }
  function project(row: JsonObject): JsonObject {
    return object(memoryProjection(row, 'training'));
  }
  async function expose(
    kind: StrategyFactKind,
    row: JsonObject,
  ): Promise<JsonObject> {
    const result = project(row);
    if (kind === 'measurements' && ctx.callId !== 'root') {
      const receipt = {
        experimentId: id,
        callId: ctx.callId,
        attempt: ctx.idempotencyKey,
        refs: [string(row.ref)],
        view: 'training',
      };
      await store.write('plugin-reads', digest(receipt), receipt);
    }
    return result;
  }
  function assertKind(kind: string): void {
    if (!['calls', 'candidates', 'measurements', 'acceptance'].includes(kind))
      throw new Error('Unknown Strategy fact collection');
  }
  async function feedback(): Promise<JsonObject[]> {
    ctx.signal.throwIfAborted();
    const stored = await optionalFact(store, 'official', id);
    if (!stored) return [];
    const { digest: ref, ...state } = stored;
    if (
      state.experimentId !== id ||
      digest(state) !== ref ||
      !Array.isArray(state.feedback) ||
      !Array.isArray(state.reports)
    )
      throw new Error('Invalid acceptance feedback');
    if (!state.feedback.length) return [];
    const scope = await visible();
    const permitted = new Set<string>();
    for (const raw of state.reports) {
      const report = object(raw);
      if (
        report.split === 'validation' &&
        report.status === 'succeeded' &&
        scope.candidates.has(String(report.candidateRef))
      )
        permitted.add('feedback-' + digest(report));
    }
    return state.feedback
      .map((raw) => object(raw))
      .filter((row) => permitted.has(string(row.ref)))
      .map(project);
  }
  async function* iterate(
    kind: StrategyFactKind,
    filters: StrategyFactFilters = {},
  ): AsyncIterable<JsonObject> {
    assertKind(kind);
    const { offset = 0, limit } = filters;
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0))
    )
      throw new Error(
        'Strategy fact offset and limit must be nonnegative integers',
      );
    if (limit === 0) return;
    if (kind === 'acceptance') {
      if (
        filters.binding ||
        filters.sessionId ||
        filters.status ||
        filters.step
      )
        return;
      yield* (await feedback()).slice(
        offset,
        limit === undefined ? undefined : offset + limit,
      );
      return;
    }
    const scope = await visible();
    let skipped = 0,
      emitted = 0;
    for await (const row of kind === 'calls'
      ? scope.calls.values()
      : await scan(kind)) {
      ctx.signal.throwIfAborted();
      const call = owner(scope, kind, row);
      if (
        !call ||
        (filters.binding !== undefined && filters.binding !== call.bindingId) ||
        (filters.sessionId !== undefined &&
          filters.sessionId !== call.sessionId) ||
        (filters.status !== undefined &&
          filters.status !== (row.status ?? call.status)) ||
        (filters.step !== undefined &&
          (!Array.isArray(call.stepPath) ||
            call.stepPath.join('/') !== filters.step))
      )
        continue;
      if (skipped++ < offset) continue;
      yield await expose(kind, row);
      if (++emitted === limit) return;
    }
  }
  const facts: StrategyFacts = {
    async get(kind, key) {
      assertKind(kind);
      if (kind === 'acceptance')
        return (await feedback()).find((row) => row.ref === key);
      const scope = await visible();
      if (kind === 'calls') {
        const call = scope.calls.get(key);
        return call ? project(call) : undefined;
      }
      const row = await optionalFact(store, kind, key);
      return row && row.ref === key && owner(scope, kind, row)
        ? expose(kind, row)
        : undefined;
    },
    async list(kind, filters) {
      const result: JsonObject[] = [];
      for await (const row of iterate(kind, filters)) result.push(row);
      return result;
    },
    iterate,
  };
  const artifacts: StrategyArtifacts = {
    async put(value) {
      ctx.signal.throwIfAborted();
      json(value);
      // A root artifact can summarize every result delivered to the Policy.
      // A plugin artifact already inherits the provenance of its producing call.
      const record = {
        experimentId: id,
        callId: ctx.callId,
        ...(ctx.callId === 'root' ? { policySources: [...delivered()] } : {}),
        ref: await ctx.artifacts.putJson(value),
      };
      const handle = 'strategy-artifact-' + digest(record);
      await store.write('strategy-artifacts', handle, record);
      return handle;
    },
    async read(handle) {
      ctx.signal.throwIfAborted();
      if (!/^strategy-artifact-[0-9a-f]{64}$/.test(handle))
        throw new Error('Unknown Strategy artifact');
      const entry = await optionalFact(store, 'strategy-artifacts', handle);
      if (
        !entry ||
        entry.experimentId !== id ||
        handle !== 'strategy-artifact-' + digest(entry) ||
        (entry.callId === 'root' && !Array.isArray(entry.policySources)) ||
        (entry.callId !== 'root' &&
          entry.callId !== ctx.callId &&
          !(await visible()).calls.has(String(entry.callId)))
      )
        throw new Error('Unknown Strategy artifact');
      if (entry.callId === 'root') {
        const sources = strings(entry.policySources);
        if (sources.length) {
          const scope = await visible();
          const visiblePaths = new Set(
            [...scope.calls.values()]
              .filter((call) => call.parentCallId === 'root')
              .map((call) => call.path),
          );
          if (sources.some((path) => !visiblePaths.has(path)))
            throw new Error('Unknown Strategy artifact');
        }
      }
      return ctx.artifacts.readJson(string(entry.ref));
    },
  };
  return { facts, artifacts };
}
