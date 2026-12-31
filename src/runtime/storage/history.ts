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
  HistoryPage,
  HistoryChange,
} from '../../contracts/observation.js';
import { mkdir, open, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { lockHistory } from './history-lock.js';
import type { JsonObject, JsonValue } from '../../contracts/index.js';
import { canonical, object, string } from '../../shared/json.js';
import {
  isPrivateRecord,
  payloadSecrets,
  redactText,
} from '../../shared/secrets.js';
import { RecordIndex } from './record-index.js';
import { atomic, safeId } from './index.js';

export interface HistoryHead extends JsonObject {
  schema: 'arsi.history/v1';
  committedSeq: number;
  committedBytes: number;
}

export function absent(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
export function missingRecord(id: string): Error {
  return Object.assign(new Error('ENOENT: Missing record: ' + id), {
    code: 'ENOENT',
  });
}

const empty: HistoryHead = {
  schema: 'arsi.history/v1',
  committedSeq: 0,
  committedBytes: 0,
};

export async function readHead(directory: string): Promise<HistoryHead> {
  return (await readBoundary(directory)).head;
}

async function readBoundary(
  directory: string,
): Promise<{ head: HistoryHead; fileId?: string }> {
  let bytes: string;
  try {
    bytes = await readFile(join(directory, 'head.json'), 'utf8');
  } catch (error) {
    if (!absent(error)) throw error;
    try {
      await stat(join(directory, 'history.jsonl'));
    } catch (journalError) {
      if (absent(journalError)) return { head: { ...empty } };
      throw journalError;
    }
    throw new Error('Missing history commit boundary', { cause: error });
  }
  const raw = object(JSON.parse(bytes));
  const { schema, committedSeq, committedBytes } = raw;
  if (
    schema === empty.schema &&
    committedSeq === 0 &&
    committedBytes === 0 &&
    raw.initialized === true
  )
    return { head: { ...empty, initialized: true } };
  if (
    schema !== empty.schema ||
    typeof committedSeq !== 'number' ||
    !Number.isSafeInteger(committedSeq) ||
    committedSeq < 1 ||
    typeof committedBytes !== 'number' ||
    !Number.isSafeInteger(committedBytes) ||
    committedBytes < 1
  )
    throw new Error('Invalid history commit boundary');
  try {
    const file = await stat(join(directory, 'history.jsonl'), { bigint: true });
    if (file.size < committedBytes)
      throw new Error('Truncated committed history');
    return {
      head: { ...raw, schema, committedSeq, committedBytes },
      fileId: file.dev + '/' + file.ino,
    };
  } catch (error) {
    if (absent(error))
      throw new Error('Missing committed history', { cause: error });
    throw error;
  }
}

/** Only compact fields and payload references enter this per-experiment index. */
export class HistoryIndex {
  head: HistoryHead = { ...empty };
  readonly events: JsonObject[] = [];
  readonly records = new RecordIndex();
  readonly calls = new Map<string, JsonObject>();
  readonly runs = new Map<string, JsonObject>();
  readonly definitions = new Map<string, JsonObject>();
  readonly attempts = new Map<string, JsonObject>();
  /** Root Policy step paths identify invocations across resume, including a lost checkpoint write. */
  readonly stepCompletions = new Map<string, JsonObject>();
  readonly attemptsByCall = new Map<string, string[]>();
  readonly parents = new Map<string, string>();
  readonly reusedBy = new Map<string, Set<string>>();
  readonly archives = new Map<string, JsonObject>();
  readonly objects = new Map<string, Map<string, JsonObject>>();
  readonly state = new Map<string, JsonObject>();
  readonly children = new Map<string, string[]>();
  readonly measurements = new Map<string, string[]>();
  experiment?: JsonObject;
  initialization?: string;

  changes(after = 0, limit = 250): HistoryPage {
    if (
      !Number.isSafeInteger(after) ||
      after < 0 ||
      after > this.head.committedSeq ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 500
    )
      throw new Error('Invalid experiment history cursor');
    const through = Math.min(this.head.committedSeq, after + limit);
    const changes = this.events
      .slice(after, through)
      .map((event): HistoryChange => {
        const {
          seq,
          at,
          type,
          ref,
          attemptId,
          retryOf,
          parentAttemptId,
          metric,
          amount,
        } = event;
        const receipt =
          typeof attemptId === 'string'
            ? this.attempts.get(attemptId)
            : undefined;
        const callId = event.callId ?? receipt?.callId;
        const status =
          event.data === undefined ? undefined : object(event.data).status;
        return {
          seq: Number(seq),
          at: string(at),
          type: string(type),
          ...(typeof ref === 'string' ? { ref } : {}),
          ...(typeof event.parentRef === 'string'
            ? { parentRef: event.parentRef }
            : {}),
          ...(typeof event.candidateRef === 'string'
            ? { candidateRef: event.candidateRef }
            : {}),
          ...(typeof attemptId === 'string' ? { attemptId } : {}),
          ...(typeof parentAttemptId === 'string' ? { parentAttemptId } : {}),
          ...(typeof retryOf === 'string' ? { retryOf } : {}),
          ...(typeof callId === 'string' ? { callId } : {}),
          ...(typeof status === 'string' ? { status } : {}),
          ...(typeof metric === 'string' && typeof amount === 'number'
            ? { metric, amount }
            : {}),
        };
      });
    return { after, through, committedSeq: this.head.committedSeq, changes };
  }
  /** Validate and compute a transition without mutating the published index.
   * The writer and cold replay use the same transition rules. */
  prepare(event: JsonObject): () => void {
    if (event.seq !== this.events.length + 1)
      throw new Error('History sequence mismatch');
    string(event.at);
    const commit = this.transition(string(event.type), event);
    return () => {
      commit();
      this.events.push(event);
    };
  }
  private usage(event: JsonObject): () => void {
    const metric = string(event.metric);
    const amount = event.amount;
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0)
      throw new Error('Invalid recorded charge');
    const budget: JsonObject = this.state.get('budgets') ?? { scopes: {} };
    const next = (target: JsonObject): number => {
      const total = target[metric] ?? 0;
      if (typeof total !== 'number' || !Number.isFinite(total + amount))
        throw new Error('Invalid budget counter');
      return total + amount;
    };
    const total = next(budget);
    const id = event.scope;
    if (typeof id !== 'string')
      return () => {
        budget[metric] = total;
        this.state.set('budgets', budget);
      };
    const scopes = object(budget.scopes);
    const scope = object(scopes[id] ?? {});
    const scoped = next(scope);
    return () => {
      budget[metric] = total;
      scope[metric] = scoped;
      scopes[id] = scope;
      this.state.set('budgets', budget);
    };
  }
  private transition(type: string, event: JsonObject): () => void {
    if (type.startsWith('attempt.')) {
      const attempt = string(event.attemptId);
      const previous = this.attempts.get(attempt);
      if (type === 'attempt.archived') {
        if (!previous) throw new Error('Missing archived attempt');
        const ref = string(event.ref);
        return () => this.archives.set(ref, previous);
      }
      if ((type === 'attempt.started') === Boolean(previous))
        throw new Error('Invalid attempt transition');
      const patch = object(event.data);
      const receipt = applyDelta(previous, event);
      for (const field of bodyKeys) {
        if (field in patch) delete receipt[field + 'Ref'];
        if (field + 'Ref' in patch) delete receipt[field];
      }
      if (
        'metadata' in patch ||
        ('metadataRef' in patch && !('memoryVersion' in patch))
      )
        delete receipt.memoryVersion;
      if ('outputRef' in patch) {
        for (const key of [
          'outputLinks',
          'selectionAccepted',
          'decisionPreview',
        ])
          if (!(key in patch)) delete receipt[key];
      }
      if ('output' in patch) {
        delete receipt.outputLinks;
        delete receipt.selectionAccepted;
        delete receipt.decisionPreview;
      }
      if ('input' in patch) delete receipt.inputLinks;
      if (!('errorRef' in receipt)) delete receipt.errorPreview;
      const callId = string(receipt.callId);
      const parent = event.parentAttemptId;
      const prior = this.calls.get(callId);
      if (previous && previous.callId !== callId)
        throw new Error('Attempt ownership mismatch');
      const debit =
        type === 'attempt.started' && event.metric !== undefined
          ? this.usage(event)
          : undefined;
      return () => {
        debit?.();
        if (!previous) {
          const ids = this.attemptsByCall.get(callId) ?? [];
          ids.push(attempt);
          this.attemptsByCall.set(callId, ids);
          if (prior && typeof receipt.recoveredFrom === 'string')
            this.archives.set(receipt.recoveredFrom, prior);
        }
        if (typeof parent === 'string') this.parents.set(attempt, parent);
        if (
          receipt.bindingId === '_application' &&
          receipt.path === 'initialize' &&
          receipt.status === 'succeeded'
        )
          this.initialization = attempt;
        if (
          receipt.strategyCall !== true &&
          receipt.parentCallId === 'root' &&
          typeof receipt.path === 'string' &&
          receipt.path.startsWith('steps/')
        ) {
          if (type === 'attempt.started')
            this.stepCompletions.delete(receipt.path);
          if (type === 'attempt.finished' && receipt.status === 'succeeded')
            this.stepCompletions.set(receipt.path, event);
        }
        this.attempts.set(attempt, receipt);
        this.calls.set(callId, receipt);
        this.records.touch('calls', callId, this.events.length + 1);
        const refs = receipt.outputLinks ?? candidateLinks(receipt.output);
        if (
          refs &&
          typeof refs === 'object' &&
          !Array.isArray(refs) &&
          Array.isArray(refs.candidateRefs)
        ) {
          for (const ref of refs.candidateRefs)
            if (
              typeof ref === 'string' &&
              this.objects.get('candidates')?.has(ref)
            )
              this.records.touch('candidates', ref, this.events.length + 1);
        }
      };
    }
    if (type === 'agent.reused') {
      const attempt = string(event.attemptId),
        parent = string(event.parentAttemptId);
      const source = this.attempts.get(attempt);
      if (
        source?.contractId !== 'contract.agent' ||
        source.status !== 'succeeded' ||
        !this.attempts.has(parent)
      )
        throw new Error('Invalid Agent reuse link');
      const targets = this.reusedBy.get(attempt) ?? new Set<string>();
      return () => {
        targets.add(parent);
        this.reusedBy.set(attempt, targets);
      };
    }
    if (type === 'evolution.updated') {
      const ref = safeId(string(event.ref));
      const run = applyDelta(this.runs.get(ref), event);
      return () => {
        this.runs.set(ref, run);
        if (typeof run.callId === 'string' && this.calls.has(run.callId))
          this.records.touch('calls', run.callId, this.events.length + 1);
      };
    }
    if (type.startsWith('experiment.')) {
      const experiment = applyDelta(this.experiment, event);
      return () => {
        this.experiment = experiment;
      };
    }
    if (event.collection !== undefined) {
      const collection = safeId(string(event.collection));
      const ref = safeId(string(event.ref));
      const objects =
        this.objects.get(collection) ?? new Map<string, JsonObject>();
      if (objects.has(ref)) throw new Error('Duplicate object publication');
      const key = event.parentRef ?? event.candidateRef;
      return () => {
        objects.set(ref, event);
        this.objects.set(collection, objects);
        if (collection === 'measurements' || collection === 'candidates')
          this.records.touch(collection, ref, this.events.length + 1);
        if (typeof key === 'string') {
          const map =
            collection === 'candidates' ? this.children : this.measurements;
          const refs = map.get(key) ?? [];
          refs.push(ref);
          map.set(key, refs);
        }
      };
    }
    if (type === 'usage.recorded') return this.usage(event);
    if (event.state !== undefined) {
      const key = string(event.state);
      const current = this.state.get(key);
      const previous = event.previousDefinition;
      const snapshot = applyDelta(current, event);
      const state = key === 'budgets' ? structuredClone(snapshot) : snapshot;
      return () => {
        if (
          type === 'definition.locked' &&
          typeof previous === 'string' &&
          current
        )
          this.definitions.set(previous, current);
        if (
          type === 'checkpoint.published' &&
          typeof event.entryKey === 'string'
        )
          this.state.set(
            'checkpoint-entries/' + event.entryKey,
            object(event.entryBackup),
          );
        this.state.set(key, state);
      };
    }
    throw new Error('Unknown history event: ' + type);
  }
}

export const bodyKeys = ['input', 'output', 'metadata', 'error'];

/** Snapshot updates are replacements. Removed fields must not survive a resume. */
export function delta(
  previous: JsonObject | undefined,
  current: JsonObject,
): JsonObject {
  if (!previous) return { data: current };
  const data: JsonObject = {};
  const removed = Object.keys(previous).filter((key) => !(key in current));
  for (const [key, value] of Object.entries(current)) {
    if (!(key in previous) || canonical(value) !== canonical(previous[key]))
      data[key] = value;
  }
  return { data, ...(removed.length ? { removed } : {}) };
}
function applyDelta(
  previous: JsonObject | undefined,
  event: JsonObject,
): JsonObject {
  const current = { ...previous, ...object(event.data) };
  if (Array.isArray(event.removed))
    for (const key of event.removed) delete current[string(key)];
  return current;
}

export interface Publication {
  event: JsonObject;
  summary?: JsonObject;
}
type Prepare = (
  index: HistoryIndex,
  seq: number,
) => Promise<Publication | undefined>;

// Runtime and guardian can hand ownership to one another. Lock only publication,
// never a plugin invocation. Readers see a committed prefix without taking a lock.
export class ExperimentHistory {
  private index = new HistoryIndex();
  private fileId?: string;
  private pending: Promise<void> = Promise.resolve();
  private readonly historyPath: string;
  constructor(readonly directory: string) {
    this.historyPath = join(directory, 'history.jsonl');
  }
  private serial<T>(job: () => Promise<T>): Promise<T> {
    const next = this.pending.then(job);
    this.pending = next.then(
      () => {},
      () => {},
    );
    return next;
  }
  snapshot(): Promise<HistoryIndex> {
    return this.serial(() => this.refresh(true));
  }
  private async refresh(readOnly = false): Promise<HistoryIndex> {
    const { head, fileId } = await readBoundary(this.directory);
    // A restored backup can replace a cached journal. Replay its validated
    // prefix from zero, without relaxing the publication boundary for writers.
    const replaced = this.fileId !== undefined && fileId !== this.fileId;
    const older =
      head.committedBytes < this.index.head.committedBytes ||
      head.committedSeq < this.index.head.committedSeq;
    if (replaced || older) {
      if (!readOnly)
        throw new Error('History commit boundary changed before publication');
      this.index = new HistoryIndex();
    }
    this.fileId = fileId;
    const index = this.index;
    const from = index.head.committedBytes;
    const length = head.committedBytes - from;
    if (!length && head.committedSeq === index.head.committedSeq) {
      this.checkSummary(head, index);
      return index;
    }
    if (!length || head.committedSeq === index.head.committedSeq)
      throw new Error('Inconsistent history commit boundary');
    try {
      const file = await open(this.historyPath, 'r');
      try {
        const stream = file.createReadStream({
          start: from,
          end: head.committedBytes - 1,
          autoClose: false,
          encoding: 'utf8',
        });
        let tail = '';
        for await (const chunk of stream) {
          const lines = (tail + chunk).split('\n');
          tail = lines.pop()!;
          for (const line of lines) {
            const apply = index.prepare(object(JSON.parse(line)));
            apply();
          }
        }
        if (tail || index.events.length !== head.committedSeq)
          throw new Error('Incomplete committed history');
      } finally {
        await file.close();
      }
      this.checkSummary(head, index);
      index.head = head;
      return index;
    } catch (error) {
      this.index = new HistoryIndex();
      throw error;
    }
  }
  private checkSummary(head: HistoryHead, index: HistoryIndex): void {
    const record = index.experiment;
    if (
      head.id !== record?.id ||
      head.status !== (record ? (record.status ?? null) : undefined)
    )
      throw new Error('Experiment summary disagrees with committed history');
  }
  publish(prepare: Prepare): Promise<void> {
    return this.serial(async () => {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const release = await lockHistory(this.historyPath);
      try {
        const index = await this.refresh();
        const seq = index.head.committedSeq + 1;
        const publication = await prepare(index, seq);
        if (!publication) return;
        const at = new Date().toISOString();
        const event: JsonObject = { ...publication.event, seq, at };
        const apply = index.prepare(event);
        const bytes = Buffer.from(canonical(event) + '\n');
        const offset = index.head.committedBytes;
        const head: HistoryHead = {
          ...index.head,
          ...publication.summary,
          committedSeq: seq,
          committedBytes: offset + bytes.length,
          updatedAt: at,
        };
        // Reserve a zero boundary so a failed first append can be retried safely.
        if (seq === 1) {
          await atomic(join(this.directory, 'head.json'), {
            ...empty,
            initialized: true,
          });
        }
        // Windows append handles cannot truncate an unpublished suffix. The
        // publication lock lets us write at the committed byte offset instead.
        const file = await open(
          this.historyPath,
          offset === 0 ? 'w' : 'r+',
          0o600,
        );
        try {
          const { size, dev, ino } = await file.stat({
            bigint: true,
          });
          this.fileId = dev + '/' + ino;
          if (size < offset) throw new Error('Truncated committed history');
          if (size > offset) await file.truncate(offset);
          let written = 0;
          while (written < bytes.length) {
            const { bytesWritten } = await file.write(
              bytes,
              written,
              bytes.length - written,
              offset + written,
            );
            if (!bytesWritten) throw new Error('Incomplete history write');
            written += bytesWritten;
          }
          await file.sync();
        } finally {
          await file.close();
        }
        await atomic(join(this.directory, 'head.json'), head);
        // No await between making a committed transition visible and advancing its cursor.
        apply();
        index.head = head;
      } catch (error) {
        this.index = new HistoryIndex();
        throw error;
      } finally {
        await release();
      }
    });
  }
}

export function attemptKey(record: JsonObject): string {
  const callId = string(record.callId);
  return typeof record.attemptId === 'string'
    ? callId + '-' + record.attemptId
    : callId;
}

export function selectionAccepted(
  output: JsonValue | undefined,
): boolean | undefined {
  if (
    !output ||
    typeof output !== 'object' ||
    Array.isArray(output) ||
    isPrivateRecord(output)
  )
    return;
  if (typeof output.accepted === 'boolean') return output.accepted;
}

/** Retain a bounded copy of the recorded action when the rest of the output is detached. */
export function decisionPreview(
  output: JsonValue | undefined,
): string | undefined {
  if (!output || typeof output !== 'object' || Array.isArray(output)) return;
  if (isPrivateRecord(output)) return;
  for (const key of [
    'reason',
    'rationale',
    'summary',
    'description',
    'message',
  ]) {
    const text = output[key];
    if (typeof text === 'string' && text.trim())
      return redactText(text.trim(), payloadSecrets(output)).slice(0, 340);
  }
}

export function candidateLinks(output: JsonValue | undefined): JsonObject {
  const links: JsonObject = {};
  if (!output || typeof output !== 'object' || Array.isArray(output))
    return links;
  for (const field of [
    'candidateRef',
    'initialCandidateRef',
    'selectedCandidateRef',
    'decisionRef',
    'measurementRef',
  ])
    if (typeof output[field] === 'string') links[field] = output[field];
  const batch = Array.isArray(output.candidates)
    ? output.candidates.map((item) =>
        item && typeof item === 'object' && !Array.isArray(item)
          ? item.candidateRef
          : null,
      )
    : output.candidateRefs;
  if (
    Array.isArray(batch) &&
    batch.length &&
    batch.every((ref) => typeof ref === 'string')
  )
    links.candidateRefs = batch;
  return links;
}

/** Keep only explicit links from the compact business input. No artifact reads for the Lead. */
export function memoryInputRefs(raw: JsonValue | undefined): JsonObject {
  const asObject = (value: JsonValue | undefined): JsonObject =>
    value && typeof value === 'object' && !Array.isArray(value) ? value : {};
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
