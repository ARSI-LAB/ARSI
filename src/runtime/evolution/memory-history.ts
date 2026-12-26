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

import { statSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import type {
  JsonObject,
  JsonValue,
  MemoryInput,
  MemoryCallResult,
  RuntimeContext,
} from '../../contracts/index.js';
import { digest, object, string } from '../../shared/json.js';
import { measurementReference } from '../manager/facts.js';
import { safeId } from '../storage/index.js';
import { PersistenceError } from '../storage/persistence-error.js';
import { ExperienceLibrary } from '../storage/experience-library.js';
import { MemoryGit } from '../storage/memory-git.js';
import {
  attemptKey,
  candidateLinks,
  HistoryIndex,
} from '../storage/history.js';
import type { ScopedStore } from '../storage/experiment-records.js';
import { restrictDerivedObservations } from './provenance.js';
import type { MemoryConfig } from './schema.js';
import { asObject, matchesObservedStep } from './evidence-window.js';

export interface MemoryAttempt {
  key: string;
  receipt: JsonObject;
  retryOf: string | null;
  trace?: string;
  objects: JsonObject[];
}
export interface MemorySource {
  callId: string;
  summary: JsonObject;
  fingerprint: string;
  attempts: MemoryAttempt[];
  callMeasurements: Map<string, string>;
}
export type MemorySelection = Map<string, MemorySource>;
function traceStamp(path: string): JsonValue {
  const stat = statSync(join(path, 'agent', 'events.jsonl'), {
    throwIfNoEntry: false,
  });
  return stat ? [stat.size, stat.mtimeMs] : null;
}
function tracePath(context: RuntimeContext, receipt: JsonObject): string {
  const path = join(
    context.dataDirectory,
    'experiments',
    safeId(context.experimentId),
    'traces',
    safeId(string(receipt.callId)),
  );
  return typeof receipt.attemptId === 'string'
    ? join(path, 'attempts', safeId(receipt.attemptId))
    : path;
}
function fingerprint(
  attempts: MemoryAttempt[],
  callMeasurements: Map<string, string>,
): string {
  return digest([
    ...attempts.map(({ key, receipt, objects, trace }) => ({
      key,
      receipt,
      objects,
      trace: trace ? traceStamp(trace) : null,
    })),
    ...callMeasurements,
  ]);
}
export function observesMemoryCall(
  config: MemoryConfig,
  record: JsonObject,
): boolean {
  const { bindings, excludeBindings, steps, excludeSteps } = config.observe;
  const binding = string(record.bindingId);
  return (
    (!bindings || bindings.includes(binding)) &&
    !excludeBindings?.includes(binding) &&
    (!steps || matchesObservedStep(record, steps)) &&
    !matchesObservedStep(record, excludeSteps)
  );
}
/** Keep only explicit links from the compact business input. No artifact reads for the Lead. */
export function memoryInputRefs(raw: JsonValue | undefined): JsonObject {
  const input = asObject(raw);
  const links = candidateLinks(input);
  for (const field of [
    'parent',
    'parentRef',
    'parentRefs',
    'measurementRefs',
    'incumbentMeasurementRef',
    'candidateMeasurementRef',
    'evidenceRefs',
  ]) {
    const value = input[field];
    if (
      typeof value === 'string' ||
      (Array.isArray(value) && value.every((ref) => typeof ref === 'string'))
    )
      links[field] = value;
  }
  for (const field of ['candidates', 'sources']) {
    const items = input[field];
    if (!Array.isArray(items)) continue;
    for (const ref of ['candidateRef', 'measurementRef']) {
      if (field === 'candidates' && ref === 'candidateRef') continue;
      const values = items
        .map((item) => asObject(item)[ref])
        .filter((value) => typeof value === 'string');
      const key =
        field === 'sources'
          ? ref === 'candidateRef'
            ? 'sourceCandidateRefs'
            : 'sourceMeasurementRefs'
          : 'measurementRefs';
      if (values.length) links[key] = values;
    }
  }
  return links;
}
function summary(
  origin: string,
  callId: string,
  record: JsonObject,
  config: MemoryConfig,
): JsonObject {
  const inputRefs = memoryInputRefs(record.input);
  const outputRefs = structuredClone(
    object(record.outputLinks ?? candidateLinks(record.output)),
  );
  if (config.evidenceView === 'training-summary') {
    for (const links of [inputRefs, outputRefs])
      for (const key of Object.keys(links))
        if (!/(?:measurement|^evidence)Refs?$/i.test(key)) delete links[key];
  }
  return {
    origin,
    callId,
    bindingId: string(record.bindingId),
    path: string(record.path),
    callStatus: string(record.status),
    inputRefs,
    outputRefs,
  };
}

/** Nested work belongs to its root business call. Backfill also inventories interrupted receipts. */
export class MemoryHistory {
  readonly lib: ExperienceLibrary;
  readonly sharing?: MemoryGit;
  private readonly origin: string;
  private readonly store: ScopedStore;
  constructor(
    readonly context: RuntimeContext,
    readonly config: MemoryConfig,
    private readonly dataset?: JsonValue,
  ) {
    this.lib = new ExperienceLibrary(context.dataDirectory, config.library);
    if (config.shared)
      this.sharing = new MemoryGit(
        this.lib,
        config.shared,
        config.sharedBranch,
      );
    this.origin = context.experimentId;
    this.store = context.facts;
  }
  private async history(): Promise<HistoryIndex> {
    if (this.store.index) return this.store.index();
    // SDK FactStore implementations can expose receipts without a file journal.
    const index = new HistoryIndex();
    for (const kind of ['call-attempts', 'calls'])
      for (const row of await this.store.list(kind)) {
        if (row.experimentId !== this.origin) continue;
        const id = string(row.callId),
          key = attemptKey(row);
        index.calls.set(id, row);
        index.attempts.set(key, row);
        index.attemptsByCall.set(id, [
          ...new Set([...(index.attemptsByCall.get(id) ?? []), key]),
        ]);
        if (
          typeof row.parentAttemptId === 'string' ||
          typeof row.parentCallId === 'string'
        )
          index.parents.set(
            key,
            string(row.parentAttemptId ?? row.parentCallId),
          );
      }
    // SDK stores expose measurements by owner even when the evaluator has a custom contract ID.
    const measurements = new Map<string, JsonObject>();
    for (const row of await this.store.list('measurements')) {
      if (
        row.experimentId !== this.origin ||
        typeof row.callId !== 'string' ||
        typeof row.ref !== 'string'
      )
        continue;
      const attempts = index.attemptsByCall.get(row.callId);
      if (!attempts?.length) continue;
      const owner =
        attempts.length === 1
          ? attempts[0]
          : attempts.find((id) => {
              const attempt = index.attempts.get(id)!;
              return (
                measurementReference(id, row) === row.ref ||
                attempt.measurementRef === row.ref ||
                asObject(attempt.outputLinks ?? attempt.output)
                  .measurementRef === row.ref
              );
            });
      measurements.set(row.ref, {
        collection: 'measurements',
        ref: row.ref,
        ...(owner ? { attemptId: owner } : { callId: row.callId }),
      });
    }
    // SDK list order is unspecified. Stable publication order is part of the source fingerprint.
    index.objects.set(
      'measurements',
      new Map(
        [...measurements].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      ),
    );
    for (const row of await this.store.list('evolution-runs'))
      if (row.experimentId === this.origin)
        index.runs.set(string(row.evolutionId), row);
    return index;
  }
  private async index(): Promise<{
    index: HistoryIndex;
    excluded: Set<string>;
  }> {
    const index = await this.history();
    const excluded = new Set<string>();
    await restrictDerivedObservations(
      {
        context: this.context,
        kind: 'memory',
        view: this.config.evidenceView,
        dataset: this.dataset,
      },
      [...index.calls.values()],
      excluded,
      (record) => observesMemoryCall(this.config, record),
    );
    return { index, excluded };
  }
  private sources(
    index: HistoryIndex,
    excluded: Set<string>,
    only?: Set<string>,
    includeRunning = false,
  ): MemorySelection {
    const nested = new Map<string, Set<string>>();
    const attach = (owner: string, child: string): void => {
      const list = nested.get(owner) ?? new Set<string>();
      list.add(child);
      nested.set(owner, list);
    };
    for (const [child, owner] of index.parents) attach(owner, child);
    for (const [child, owners] of index.reusedBy)
      for (const owner of owners) attach(owner, child);
    const publications = new Map<string, JsonObject[]>();
    const byCall = new Map<string, string[]>();
    for (const kind of ['candidates', 'measurements'])
      for (const row of index.objects.get(kind)?.values() ?? []) {
        if (
          kind === 'measurements' &&
          typeof row.callId === 'string' &&
          !row.attemptId
        ) {
          const refs = byCall.get(row.callId) ?? [];
          refs.push(string(row.ref));
          byCall.set(row.callId, refs);
        }
        if (typeof row.attemptId !== 'string') continue;
        const objects = publications.get(row.attemptId) ?? [];
        objects.push(row);
        publications.set(row.attemptId, objects);
      }
    const result: MemorySelection = new Map();
    for (const [callId, record] of index.calls) {
      if (excluded.has(callId) || (only && !only.has(callId))) continue;
      if (
        record.parentCallId !== 'root' ||
        typeof record.path !== 'string' ||
        !record.path.startsWith('steps/') ||
        (!includeRunning && record.status === 'running')
      )
        continue;
      const pending = new Set(index.attemptsByCall.get(callId));
      const attempts: MemoryAttempt[] = [];
      const callMeasurements = new Map<string, string>();
      const traces = new Set<string>();
      for (const key of pending) {
        const receipt = index.attempts.get(key)!;
        if (
          receipt.callId !== callId &&
          this.config.observe.excludeBindings?.includes(
            string(receipt.bindingId),
          )
        )
          continue;
        if (
          excluded.has(string(receipt.callId)) ||
          receipt.bindingId === '_memory' ||
          receipt.bindingId === '_reflection' ||
          receipt.bindingId === '_recommender' ||
          asObject(receipt.metadata).memoryRole === 'recommender'
        )
          continue;
        for (const child of nested.get(key) ?? []) pending.add(child);
        const owner = string(receipt.callId);
        for (const ref of byCall.get(owner) ?? [])
          callMeasurements.set(ref, owner);
        const ids = index.attemptsByCall.get(owner)!;
        const retryOf = ids[ids.indexOf(key) - 1] ?? null;
        const source =
          typeof receipt.traceAttemptId === 'string'
            ? index.attempts.get(receipt.traceAttemptId)
            : receipt;
        const trace =
          source?.contractId === 'contract.agent'
            ? tracePath(this.context, source)
            : undefined;
        attempts.push({
          key,
          receipt,
          retryOf,
          objects: publications.get(key) ?? [],
          ...(trace && !traces.has(trace) ? { trace } : {}),
        });
        if (trace) traces.add(trace);
      }
      result.set(callId, {
        callId,
        summary: summary(this.origin, callId, record, this.config),
        attempts,
        callMeasurements,
        fingerprint: fingerprint(attempts, callMeasurements),
      });
    }
    return result;
  }
  /** Reuse a prepared review only for the same request and unchanged source material. */
  async preparedBackfill(stepPath: string): Promise<JsonObject | undefined> {
    const { index, excluded } = await this.index();
    const prior = [...index.runs.values()]
      .reverse()
      .find(
        (run) =>
          run.kind === 'memory' &&
          run.policyScopeId === 'memory-backfill' &&
          run.stepPath === stepPath &&
          run.configDigest === this.config.digest,
      );
    if (prior?.status !== 'prepared' || !Array.isArray(prior.sourceStamps))
      return;
    const sources = this.sources(
      index,
      excluded,
      new Set(prior.sourceStamps.map((raw) => string(object(raw).callId))),
      true,
    );
    if (
      prior.sourceStamps.length &&
      prior.sourceStamps.every((raw) => {
        const stamp = object(raw);
        return (
          stamp.origin === this.origin &&
          sources.get(string(stamp.callId))?.fingerprint ===
            string(stamp.fingerprint)
        );
      })
    )
      return prior;
  }
  async select(
    trigger: MemoryInput['trigger'] | 'register',
    callIds?: string[],
    dryRun = false,
    replay?: { prior: JsonObject; results: MemoryCallResult[] },
  ): Promise<MemorySelection> {
    const { index, excluded } = await this.index();
    const sources = this.sources(
      index,
      excluded,
      callIds && new Set(callIds),
      trigger === 'backfill',
    );
    for (const id of callIds ?? [])
      if (!sources.has(id))
        throw new Error('Not a business call of this experiment: ' + id);
    const last = new Map<string, JsonObject>();
    const resumed = new Set<string>();
    for (const row of index.runs.values()) {
      if (row.kind !== 'memory' || row.library !== this.lib.name) continue;
      // Fingerprints are saved before any graph edits. A crash after the SQLite
      // commit can then be reconciled even if no result was journaled yet.
      for (const entries of [row.sourceStamps, row.results]) {
        if (!Array.isArray(entries)) continue;
        for (const result of entries) {
          const record = object(result);
          if (record.origin !== this.origin) continue;
          const id = string(record.callId);
          last.set(id, record);
          if (replay && row.evolutionId === replay.prior.evolutionId)
            resumed.add(id);
          else resumed.delete(id);
        }
      }
    }
    if (!sources.size) return sources;
    const select = (db?: DatabaseSync): MemorySelection => {
      const result: MemorySelection = new Map();
      const statuses = new Map(
        db
          ?.prepare(
            'SELECT callId,status FROM experiment_records WHERE origin=?',
          )
          .all(this.origin)
          .map((row) => [String(row.callId), row.status]),
      );
      const upsert = dryRun
        ? undefined
        : db?.prepare(
            `INSERT INTO experiment_records VALUES(?,?,'pending') ON CONFLICT(origin,callId) DO UPDATE SET status='pending'`,
          );
      for (const [id, source] of sources) {
        const prior = last.get(id);
        const changed = prior && prior.fingerprint !== source.fingerprint;
        if (
          !statuses.has(id) ||
          changed ||
          source.summary.callStatus === 'running'
        )
          upsert?.run(this.origin, id);
        else if (
          replay &&
          prior &&
          resumed.has(id) &&
          (statuses.get(id) === 'processed' || prior.status === 'pending')
        ) {
          replay.results.push({
            origin: this.origin,
            callId: id,
            fingerprint: source.fingerprint,
            status: statuses.get(id) === 'processed' ? 'processed' : 'pending',
            reason:
              typeof prior.reason === 'string'
                ? prior.reason
                : 'Recovered committed Memory result.',
          });
          continue;
        } else if (statuses.get(id) === 'processed') continue;
        if (
          trigger === 'register' ||
          !observesMemoryCall(this.config, index.calls.get(id)!)
        )
          continue;
        if (
          !changed &&
          prior?.status === 'pending' &&
          (trigger === 'loop' || trigger === 'after-step')
        )
          continue;
        result.set(id, source);
      }
      return result;
    };
    if (dryRun) return this.lib.read(select) ?? select();
    if (trigger === 'backfill') this.context.signal.throwIfAborted();
    return this.lib.write((db) => {
      this.sharing?.bind();
      return select(db);
    });
  }
  private sourceErrors(
    index: HistoryIndex,
    excluded: Set<string>,
    sources: MemorySelection,
    keys: Set<string>,
  ): Map<string, string> {
    this.context.signal.throwIfAborted();
    const current = this.sources(index, excluded, keys);
    const errors = new Map<string, string>();
    for (const id of keys)
      if (
        !sources.has(id) ||
        sources.get(id)?.fingerprint !== current.get(id)?.fingerprint
      )
        errors.set(
          id,
          'Source material changed for ' + id + '. Read the call again.',
        );
    return errors;
  }
  async verify(
    sources: MemorySelection,
    ids: Iterable<string>,
  ): Promise<() => void> {
    const keys = new Set(ids);
    const { index, excluded } = await this.index();
    return () => {
      const [reason] = this.sourceErrors(
        index,
        excluded,
        sources,
        keys,
      ).values();
      if (reason) throw new Error(reason);
    };
  }
  /** Commit eligible calls together. A stale call stays pending without blocking its peers. */
  async complete(
    sources: MemorySelection,
    ids: string[],
  ): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const { index, excluded } = await this.index();
    try {
      return this.lib.write((db) => {
        const errors = this.sourceErrors(
          index,
          excluded,
          sources,
          new Set(ids),
        );
        const mark = db.prepare(
          "UPDATE experiment_records SET status='processed' WHERE origin=? AND callId=? AND status='pending'",
        );
        for (const id of ids)
          if (!errors.has(id) && !mark.run(this.origin, id).changes)
            errors.set(id, 'Processing state changed concurrently.');
        return errors;
      });
    } catch (error) {
      this.context.signal.throwIfAborted();
      throw new PersistenceError(error);
    }
  }
}
