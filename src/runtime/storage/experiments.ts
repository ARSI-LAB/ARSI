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

import { MissingStateCheckpoint } from '../policy/checkpoint.js';
import type { AttemptWrite, ScopedStore } from './experiment-records.js';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  ArtifactStore,
  FactStore,
  JsonObject,
  JsonValue,
} from '../../contracts/index.js';
import { canonical, digest, object, string } from '../../shared/json.js';
import {
  payloadSecrets,
  redactText,
  secretValues,
} from '../../shared/secrets.js';
import { FileArtifacts, FileFacts, atomic, safeId } from './index.js';
import {
  absent,
  attemptKey,
  bodyKeys,
  delta,
  candidateLinks,
  decisionPreview,
  selectionAccepted,
  memoryInputRefs,
  ExperimentHistory,
  missingRecord,
  readHead,
  type HistoryHead,
  type HistoryIndex,
  type Publication,
} from './history.js';

const byExperiment = new Set([
  'official',
  'strategy-progress',
  'experiments',
  'definitions',
  'controls',
  'checkpoints',
  'watchdog',
  'watchdog-startups',
  'budgets',
  'activations',
  'cleanup',
]);
const publications = new Map([
  ['candidates', 'candidate.created'],
  ['measurements', 'measurement.recorded'],
  ['memory-revisions', 'memory.created'],
  ['revisions', 'revision.created'],
  ['evidence-views', 'evidence.recorded'],
  ['strategy-artifacts', 'strategy.artifact'],
]);
const folders = new Map([
  ['candidates', 'candidates'],
  ['measurements', 'measurements'],
  ['memory-revisions', 'evolution/memory'],
  ['revisions', 'evolution/revisions'],
  ['evolution-runs', 'evolution/runs'],
  ['plugin-builds', 'evolution/builds'],
  ['plugin-reads', 'evolution/reads'],
  ['plugin-loads', 'evolution/loads'],
  ['plugin-repairs', 'evolution/repairs'],
  ['plugin-drafts', 'evolution/drafts'],
  ['evidence-views', 'evolution/evidence'],
  ['strategy-artifacts', 'strategy/artifacts'],
  ['strategy-attempts', 'strategy/attempts'],
  ['checkpoint-entries', 'runtime/checkpoints/entries'],
  ['policy-trigger-checkpoints', 'runtime/checkpoints/triggers'],
]);
const singleFiles = new Map([
  ['official', 'runtime/official.json'],
  ['strategy-progress', 'strategy/progress.json'],
  ['controls', 'runtime/control.json'],
  ['watchdog-startups', 'watchdog/startup.json'],
  ['cleanup', 'runtime/cleanup.json'],
]);

async function read(path: string): Promise<JsonObject> {
  return object(JSON.parse(await readFile(path, 'utf8')));
}
/** ENOENT denotes an unpublished fact only until the journal commits a reference. */
async function committed<T>(name: string, source: Promise<T>): Promise<T> {
  try {
    return await source;
  } catch (error) {
    if (absent(error))
      throw new Error('Missing committed ' + name, { cause: error });
    throw error;
  }
}
async function exists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch (error) {
    if (absent(error)) return false;
    throw error;
  }
}
function required(value: JsonObject | undefined, key: string): JsonObject {
  if (!value) throw missingRecord(key);
  return structuredClone(value);
}

/** The workspace catalog never opens another experiment for a scoped query. */
export class ExperimentStore implements FactStore {
  private readonly stores = new Map<string, ExperimentFiles>();
  constructor(
    readonly directory: string,
    private readonly artifactsFor?: (id: string) => ArtifactStore,
  ) {}
  forExperiment(id: string): ExperimentFiles {
    const files =
      this.stores.get(id) ??
      new ExperimentFiles(
        join(this.directory, 'experiments', safeId(id)),
        id,
        this.artifactsFor?.(id),
      );
    this.stores.delete(id);
    this.stores.set(id, files);
    if (this.stores.size > 32)
      this.stores.delete(this.stores.keys().next().value!);
    return files;
  }
  private async directories(): Promise<string[]> {
    const base = join(this.directory, 'experiments');
    let entries;
    try {
      entries = await readdir(base, { withFileTypes: true });
    } catch (error) {
      if (absent(error)) return [];
      throw error;
    }
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  }
  experimentIds(): Promise<string[]> {
    return this.listIds('experiments');
  }
  async listIds(kind: string): Promise<string[]> {
    const file = singleFiles.get(kind) ?? 'head.json';
    const ids: string[] = [];
    for (const id of await this.directories()) {
      const directory = join(this.directory, 'experiments', id);
      if (
        (await exists(join(directory, file))) ||
        (file === 'head.json' &&
          (await exists(join(directory, 'history.jsonl'))))
      )
        ids.push(safeId(id));
    }
    return ids.sort();
  }
  async read(kind: string, key: string): Promise<JsonObject> {
    if (byExperiment.has(kind)) return this.forExperiment(key).read(kind, key);
    // Only global SDK lookups by opaque ref (e.g. applying a revision) need discovery.
    for (const id of await this.listIds('experiments')) {
      try {
        return await this.forExperiment(id).read(kind, key);
      } catch (error) {
        if (!absent(error)) throw error;
      }
    }
    throw missingRecord(key);
  }
  async write(kind: string, key: string, value: JsonObject): Promise<void> {
    const id = byExperiment.has(kind)
      ? key
      : string(value.experimentId, 'experimentId');
    return this.forExperiment(id).write(kind, key, value);
  }
  private summary(id: string, head: HistoryHead): JsonObject | undefined {
    if (head.id === undefined && head.status === undefined) return;
    if (head.id !== id || typeof head.status !== 'string')
      throw new Error('Invalid experiment summary');
    return {
      id,
      recipeId: head.recipeId,
      status: head.status,
      startedAt: head.startedAt,
      finishedAt: head.finishedAt,
      recipe: { policy: head.policyId ? { id: head.policyId } : {} },
      error: head.error ?? null,
    };
  }
  /** Only the read-only catalog can tolerate a damaged neighbor. Resource checks stay strict. */
  async catalog(): Promise<JsonObject[]> {
    const rows: JsonObject[] = [];
    for (const id of await this.directories()) {
      try {
        const summary = this.summary(
          id,
          await readHead(join(this.directory, 'experiments', safeId(id))),
        );
        if (summary) rows.push(summary);
        else {
          const startup = join(
            this.directory,
            'experiments',
            id,
            'watchdog/startup.json',
          );
          if (await exists(startup)) {
            const record = await read(startup);
            if (record.id !== id || typeof record.status !== 'string')
              throw new Error('Invalid Watchdog startup');
            if (record.recipe != null) {
              const policy = object(record.recipe).policy;
              if (policy != null) object(policy);
            }
            rows.push(record);
          }
        }
      } catch {
        rows.push({ id, status: 'unreadable' });
      }
    }
    return rows;
  }
  async *scan(kind: string): AsyncGenerator<JsonObject> {
    for (const id of await this.listIds(kind)) {
      if (kind === 'experiments') {
        const row = this.summary(
          id,
          (await this.forExperiment(id).index()).head,
        );
        if (row) yield row;
      } else yield* this.forExperiment(id).scan(kind);
    }
  }
  async list(kind: string): Promise<JsonObject[]> {
    const rows: JsonObject[] = [];
    for await (const item of this.scan(kind)) rows.push(item);
    return rows;
  }
}

const inlineLimit = 4096;

function matchesOutput(receipt: JsonObject, output: JsonValue): boolean {
  return typeof receipt.outputRef === 'string'
    ? receipt.outputRef === 'artifact:' + digest(output)
    : receipt.output !== undefined &&
        canonical(receipt.output) === canonical(output);
}

/** Receipts are projections of committed attempts. No second mutable calls table. */
export class ExperimentFiles implements ScopedStore {
  readonly history: ExperimentHistory;
  private readonly runtime: FileFacts;
  private pendingEntry?: { key: string; record: JsonObject };

  // The publication event commits the reconstruction data alongside the head.
  // Large values use verified artifacts and can also be recovered from the local copy.
  private async backup(record: JsonObject): Promise<JsonObject> {
    if (Buffer.byteLength(JSON.stringify(record)) <= inlineLimit)
      return { snapshot: record };
    return {
      snapshotRef: await this.artifacts.putJson(record),
      ...(record.stateWrite === true && record.kind === 'step'
        ? { statePath: string(record.path) }
        : {}),
    };
  }
  private async reconstruct(
    backup: JsonObject,
    path: string,
  ): Promise<JsonObject> {
    if (backup.snapshot !== undefined)
      return structuredClone(object(backup.snapshot));
    const ref = string(backup.snapshotRef);
    try {
      return object(await this.artifacts.readJson(ref));
    } catch (error) {
      const copy = await read(path);
      if ('artifact:' + digest(copy) !== ref)
        throw new Error('Committed recovery data is unavailable', {
          cause: error,
        });
      return copy;
    }
  }
  constructor(
    readonly directory: string,
    readonly id: string,
    readonly artifacts: ArtifactStore = new FileArtifacts(
      join(directory, 'artifacts'),
    ),
  ) {
    this.history = new ExperimentHistory(directory);
    this.runtime = new FileFacts(join(directory, 'runtime'));
  }
  index(): Promise<HistoryIndex> {
    return this.history.snapshot();
  }
  /** Resolve an incident file from the selected journal prefix, even after a later recovery. */
  async watchdogAt(index: HistoryIndex): Promise<JsonObject | undefined> {
    const entry = index.state.get('watchdog');
    if (entry) return this.readStateFile('watchdog', string(entry.file));
  }
  async charge(
    metric: string,
    amount: number,
    callId: string,
    scope?: string,
    attemptId?: string,
  ): Promise<void> {
    if (!Number.isFinite(amount) || amount < 0 || !metric)
      throw new Error('Invalid budget charge');
    await this.history.publish(async () => ({
      event: {
        type: 'usage.recorded',
        metric,
        amount,
        callId,
        ...(scope ? { scope } : {}),
        ...(attemptId && attemptId !== callId ? { attemptId } : {}),
      },
    }));
  }
  async assertNew(): Promise<void> {
    if ((await this.history.snapshot()).experiment)
      throw new Error('Experiment already exists; use --resume');
    // A legacy workspace can have resources but no journal. Never reuse its ID.
    for (const path of [
      join(
        this.directory,
        '..',
        '..',
        'facts',
        'experiments',
        this.id + '.json',
      ),
      join(this.directory, 'calls'),
    ]) {
      try {
        await stat(path);
      } catch (error) {
        if (absent(error)) continue;
        throw error;
      }
      throw new Error(
        'Experiment ID belongs to an older store. Choose a new ID',
      );
    }
  }
  private path(kind: string, key: string): string {
    const single = singleFiles.get(kind);
    if (single && key === this.id) return join(this.directory, single);
    return join(
      this.directory,
      folders.get(kind) ?? join('runtime', safeId(kind)),
      safeId(key) + '.json',
    );
  }
  private async expand(data: JsonObject): Promise<JsonObject> {
    const value = structuredClone(data);
    for (const key of bodyKeys) {
      const ref = value[key + 'Ref'];
      if (typeof ref === 'string') {
        value[key] = await committed(
          key + ' artifact',
          this.artifacts.readJson(ref),
        );
        delete value[key + 'Ref'];
      }
    }
    delete value.outputLinks;
    delete value.inputLinks;
    delete value.selectionAccepted;
    delete value.decisionPreview;
    delete value.errorPreview;
    delete value.memoryVersion;
    return value;
  }
  private async pack(
    data: JsonObject,
    input = data.input,
  ): Promise<JsonObject> {
    // SDK writes can supply a complete receipt or a patch. Mask errors before detaching payloads.
    if (typeof data.error === 'string' && input !== undefined)
      data.error = redactText(data.error, payloadSecrets(input));
    for (const key of bodyKeys) {
      const body = data[key];
      if (
        body === undefined ||
        Buffer.byteLength(JSON.stringify(body)) <= inlineLimit
      )
        continue;
      if (key === 'error' && typeof body === 'string')
        data.errorPreview = redactText(body, secretValues()).slice(0, 1024);
      if (key === 'input') data.inputLinks = memoryInputRefs(body);
      if (key === 'output') {
        data.outputLinks = candidateLinks(body);
        const preview = decisionPreview(body);
        if (preview) data.decisionPreview = preview;
        const accepted = selectionAccepted(body);
        if (accepted !== undefined) data.selectionAccepted = accepted;
      }
      if (
        key === 'metadata' &&
        body &&
        typeof body === 'object' &&
        !Array.isArray(body) &&
        typeof body.memoryVersionRef === 'string'
      )
        data.memoryVersion = body.memoryVersionRef;
      data[key + 'Ref'] = await this.artifacts.putJson(body);
      delete data[key];
    }
    return data;
  }
  private async receipt(
    index: HistoryIndex,
    key: string,
    value: JsonObject,
    start?: Extract<AttemptWrite, { type: 'attempt.started' }>,
  ): Promise<Publication | undefined> {
    const record: JsonObject = { ...value, callId: key, experimentId: this.id };
    const attemptId = attemptKey(record);
    const previous = index.attempts.get(attemptId);
    if (previous && index.calls.get(key) !== previous)
      throw new Error('Cannot update an inactive call attempt');
    const data = await this.pack(record);
    if (previous && !start) {
      // A direct SDK write replaces the receipt. Runtime transitions use explicit patches.
      const patch = delta(previous, data);
      if (!patch.removed && !Object.keys(object(patch.data)).length) return;
      return { event: { type: 'attempt.updated', attemptId, ...patch } };
    }
    const parent =
      typeof value.parentCallId === 'string'
        ? index.calls.get(value.parentCallId)
        : undefined;
    const prior = index.calls.get(key);
    return {
      event: {
        type: 'attempt.started',
        attemptId,
        ...(start?.operation
          ? {
              metric: 'operations',
              amount: 1,
              ...(start.operation.scope
                ? { scope: start.operation.scope }
                : {}),
            }
          : {}),
        data,
        ...(!previous && parent ? { parentAttemptId: attemptKey(parent) } : {}),
        ...(!previous && prior ? { retryOf: attemptKey(prior) } : {}),
      },
    };
  }
  private async lifecycle(
    index: HistoryIndex,
    seq: number,
    value: JsonObject,
  ): Promise<Publication> {
    const { recipe, output, partialOutput, ...rest } = value;
    const data: JsonObject = rest;
    const definition = index.state.get('definitions');
    if (definition) data.definitionFile = string(definition.file);
    else if (recipe !== undefined) {
      data.recipeRef = await this.artifacts.putJson(recipe);
    }
    if (output !== undefined || partialOutput !== undefined) {
      const resultRef =
        value.status === 'succeeded' || value.status === 'degraded'
          ? 'result.json'
          : 'runtime/results/' + seq + '.json';
      await atomic(join(this.directory, resultRef), {
        ...(output !== undefined ? { output } : {}),
        ...(partialOutput !== undefined ? { partialOutput } : {}),
      });
      data.resultRef = resultRef;
    }
    const type =
      value.status !== 'running'
        ? 'experiment.finished'
        : !index.experiment
          ? 'experiment.started'
          : index.experiment.status === 'running' &&
              index.experiment.definitionFile === data.definitionFile
            ? 'experiment.initialized'
            : 'experiment.resumed';
    const policy = recipe ? object(recipe).policy : null;
    const summary: JsonObject = {
      id: this.id,
      status: value.status ?? null,
      startedAt: value.startedAt ?? null,
      finishedAt: value.finishedAt ?? null,
      recipeId: value.recipeId ?? null,
      policyId: policy
        ? (object(policy).id ?? object(policy).ref ?? null)
        : null,
      error:
        typeof value.error === 'string' ? value.error.slice(0, 1024) : null,
    };
    const initialization =
      index.initialization && index.attempts.get(index.initialization);
    if (
      initialization &&
      data.application !== undefined &&
      matchesOutput(initialization, data.application)
    ) {
      data.initializedBy = string(index.initialization);
      delete data.application;
    }
    return {
      event: { type, ...delta(index.experiment, await this.pack(data)) },
      summary,
    };
  }
  async result(ref: string): Promise<JsonObject> {
    if (!/^(result|runtime\/results\/[0-9]+)\.json$/.test(ref))
      throw new Error('Invalid result path');
    return read(join(this.directory, ref));
  }
  async overview(): Promise<JsonObject> {
    const index = await this.history.snapshot();
    const record = required(index.experiment, this.id);
    if (typeof record.recipeRef === 'string') {
      record.recipe = await committed(
        'recipe artifact',
        this.artifacts.readJson(record.recipeRef),
      );
      delete record.recipeRef;
    } else if (typeof record.definitionFile === 'string') {
      record.recipe = (
        await this.readStateFile('definitions', record.definitionFile)
      ).recipe;
      delete record.definitionFile;
    }
    return this.expand(record);
  }
  async attempt(callId: string, attemptId: string): Promise<JsonObject> {
    const index = await this.index();
    const receipt = index.attempts.get(safeId(attemptId));
    if (
      !receipt ||
      receipt.callId !== callId ||
      receipt.experimentId !== this.id
    )
      throw missingRecord('call attempt');
    return this.expand(structuredClone(receipt));
  }
  /** Only replace the output of a completed root invocation. Keep the Policy state patch intact. */
  private async packCheckpoint(entry: JsonObject): Promise<void> {
    if (entry.kind !== 'step') return;
    const value = object(entry.value);
    const result = object(value.result);
    if (result.kind !== 'completed' || result.output === undefined) return;
    const event = (await this.index()).stepCompletions.get(string(entry.path));
    if (event && matchesOutput(object(event.data), result.output))
      value.result = {
        kind: 'attempt',
        attemptId: event.attemptId,
        seq: event.seq,
      };
  }

  private async expandCheckpoint(entry: JsonObject): Promise<JsonObject> {
    if (entry.kind !== 'step') return entry;
    const value = object(entry.value);
    const result = object(value.result);
    if (result.kind !== 'attempt') return entry;
    const index = await this.index();
    // Pin the exact completion, even if a later retry publishes another result at the same path.
    const event =
      typeof result.seq === 'number' ? index.events[result.seq - 1] : undefined;
    const receipt = index.attempts.get(
      string(result.attemptId, 'checkpoint attemptId'),
    );
    if (
      event?.type !== 'attempt.finished' ||
      event.attemptId !== result.attemptId ||
      receipt?.experimentId !== this.id ||
      receipt.parentCallId !== 'root' ||
      receipt.path !== entry.path
    )
      throw new Error('Invalid checkpoint attempt reference');
    const outcome = await this.expand(object(event.data));
    if (outcome.status !== 'succeeded' || outcome.output === undefined)
      throw new Error('Missing checkpoint attempt output');
    value.result = { kind: 'completed', output: outcome.output };
    return entry;
  }

  private async evolution(
    ref: string,
    record: JsonObject,
  ): Promise<JsonObject> {
    const run = await this.expand(record);
    if (run.hasResult) {
      run.result = await committed(
        'evolution result',
        read(this.path('evolution-runs', ref)),
      );
      delete run.hasResult;
    }
    return run;
  }
  async read(kind: string, key: string): Promise<JsonObject> {
    safeId(key);
    if (byExperiment.has(kind) && key !== this.id) throw missingRecord(key);
    if (kind === 'experiments') {
      const record = await this.overview();
      if (typeof record.initializedBy === 'string') {
        const initialization = (await this.history.snapshot()).attempts.get(
          record.initializedBy,
        );
        if (!initialization)
          throw new Error('Missing committed initialization attempt');
        record.application = (await this.expand(initialization)).output;
        delete record.initializedBy;
      }
      if (typeof record.resultRef === 'string') {
        Object.assign(
          record,
          await committed('experiment result', this.result(record.resultRef)),
        );
        delete record.resultRef;
      }
      return record;
    }
    if (kind === 'evolution-runs') {
      const index = await this.history.snapshot();
      return this.evolution(key, required(index.runs.get(key), key));
    }
    if (kind === 'calls' || kind === 'call-attempts') {
      const index = await this.history.snapshot();
      return this.expand(
        required(
          (kind === 'calls' ? index.calls : index.archives).get(key),
          key,
        ),
      );
    }
    if (
      [
        'definitions',
        'definition-attempts',
        'watchdog',
        'activations',
        'budgets',
        'checkpoints',
      ].includes(kind)
    ) {
      const index = await this.history.snapshot();
      const state = required(
        kind === 'definition-attempts'
          ? index.definitions.get(key)
          : index.state.get(kind),
        key,
      );
      if (kind === 'definition-attempts') kind = 'definitions';
      if (kind === 'budgets' || kind === 'checkpoints') return state;
      if (kind === 'activations' && state.recovery)
        return this.reconstruct(
          object(state.recovery),
          join(
            this.directory,
            'runtime',
            kind,
            safeId(string(state.file)) + '.json',
          ),
        );
      return this.readStateFile(kind, string(state.file));
    }
    if (publications.has(kind)) {
      const index = await this.history.snapshot();
      return this.published(index, kind, key);
    }
    if (
      kind === 'checkpoint-entries' ||
      kind === 'policy-trigger-checkpoints'
    ) {
      const index = await this.history.snapshot();
      const backup = index.state.get(kind + '/' + key);
      if (backup) {
        let record: JsonObject;
        try {
          record = await this.reconstruct(backup, this.path(kind, key));
        } catch (error) {
          if (
            kind === 'checkpoint-entries' &&
            typeof backup.statePath === 'string'
          )
            throw new MissingStateCheckpoint(
              backup.statePath,
              string(backup.snapshotRef),
              error,
            );
          throw error;
        }
        return kind === 'checkpoint-entries'
          ? this.expandCheckpoint(record)
          : record;
      }
    }
    const entry = await read(this.path(kind, key));
    return kind === 'checkpoint-entries' ? this.expandCheckpoint(entry) : entry;
  }
  private readStateFile(kind: string, file: string): Promise<JsonObject> {
    const path =
      kind === 'definitions' && file === 'experiment'
        ? join(this.directory, 'experiment.json')
        : join(this.directory, 'runtime', kind, safeId(file) + '.json');
    return committed(kind + ' record', read(path));
  }
  async published(
    index: HistoryIndex,
    kind: string,
    key: string,
  ): Promise<JsonObject> {
    if (!index.objects.get(kind)?.has(key)) throw missingRecord(key);
    const value = await committed(
      kind + ' record ' + key,
      read(this.path(kind, key)),
    );
    if (value.experimentId !== undefined && value.experimentId !== this.id)
      throw new Error('Record belongs to another experiment');
    if (
      (kind === 'measurements' || kind === 'candidates') &&
      value.ref !== undefined &&
      value.ref !== key
    )
      throw new Error('Published record identity mismatch');
    return value;
  }
  private assertOwner(kind: string, key: string, value: JsonObject): void {
    safeId(key);
    if (
      (byExperiment.has(kind) && key !== this.id) ||
      (kind === 'experiments' && value.id !== this.id) ||
      (value.experimentId !== undefined && value.experimentId !== this.id)
    )
      throw new Error('Cannot write records for another experiment');
  }
  async commitAttempt(
    receipt: JsonObject,
    change: AttemptWrite,
  ): Promise<void> {
    const key = string(receipt.callId);
    this.assertOwner('calls', key, receipt);
    if (change.type === 'attempt.started') {
      const value = structuredClone(receipt);
      return this.history.publish((index) =>
        this.receipt(index, key, value, change),
      );
    }
    const attemptId = attemptKey(receipt);
    const { type, patch } = structuredClone(change);
    return this.history.publish(async (index) => {
      const previous = index.attempts.get(attemptId);
      if (
        !previous ||
        index.calls.get(key) !== previous ||
        previous.status !== 'running'
      )
        throw new Error('Cannot update an inactive call attempt');
      return {
        event: { type, attemptId, data: await this.pack(patch, receipt.input) },
      };
    });
  }
  reuseAgent(receipt: JsonObject, parentAttemptId: string): Promise<void> {
    const attemptId = attemptKey(receipt);
    return this.history.publish(async (index) => {
      if (
        index.parents.get(attemptId) === parentAttemptId ||
        index.reusedBy.get(attemptId)?.has(parentAttemptId)
      )
        return;
      return { event: { type: 'agent.reused', attemptId, parentAttemptId } };
    });
  }
  publishCandidate(candidate: JsonObject, callId: string): Promise<void> {
    return this.publish('candidates', string(candidate.ref), candidate, {
      callId,
    });
  }
  recordMeasurement(measurement: JsonObject, itemCount: number): Promise<void> {
    return this.publish('measurements', string(measurement.ref), measurement, {
      itemCount,
    });
  }
  write(kind: string, key: string, value: JsonObject): Promise<void> {
    return this.publish(kind, key, value);
  }
  private async publish(
    kind: string,
    key: string,
    value: JsonObject,
    links?: { callId?: string; itemCount?: number },
  ): Promise<void> {
    this.assertOwner(kind, key, value);
    const record = structuredClone(value);
    if (
      !publications.has(kind) &&
      ![
        'experiments',
        'calls',
        'call-attempts',
        'evolution-runs',
        'definitions',
        'activations',
        'watchdog',
        'checkpoints',
        'budgets',
      ].includes(kind)
    ) {
      if (
        kind === 'policy-trigger-checkpoints' &&
        (await this.index()).state.get('definitions')?.trackProgress
      ) {
        await atomic(this.path(kind, key), record);
        await this.history.publish(async () => ({
          event: {
            type: 'trigger.matched',
            state: kind + '/' + key,
            data: { snapshot: record },
          },
        }));
        return;
      }
      if (kind === 'checkpoint-entries') {
        const previous =
          record.stateWrite === true &&
          (await this.index()).state.get(kind + '/' + key);
        if (previous) {
          if (
            previous.snapshotRef !== 'artifact:' + digest(record) ||
            previous.statePath !== record.path
          )
            throw new Error('Cannot replace a committed State checkpoint');
          await atomic(this.path(kind, key), record);
          await this.history.publish(async (index) => ({
            event: {
              type: 'checkpoint.recovered',
              state: kind + '/' + key,
              data: previous,
              ref: key,
              path: record.path,
              reason:
                'State rebuilt from earlier checkpoints and verified against the committed digest',
              revisionRef:
                index.state.get('activations')?.reflectionRevisionRef ?? null,
              lostSteps: 0,
            },
          }));
          return;
        }
        await this.packCheckpoint(record);
        await atomic(this.path(kind, key), record);
        this.pendingEntry = { key, record };
        return;
      }
      return atomic(this.path(kind, key), record);
    }
    await this.history.publish(async (index, seq) => {
      if (kind === 'experiments') return this.lifecycle(index, seq, record);
      if (kind === 'evolution-runs') {
        const previous = index.runs.get(key);
        if (record.result !== undefined) {
          if (previous?.hasResult) {
            if (
              canonical(
                await committed('evolution result', read(this.path(kind, key))),
              ) !== canonical(record.result)
            )
              throw new Error(
                'Immutable evolution result cannot be overwritten',
              );
          } else await atomic(this.path(kind, key), record.result);
          delete record.result;
          record.hasResult = true;
        }
        const patch = delta(previous, await this.pack(record));
        if (
          previous &&
          !patch.removed &&
          !Object.keys(object(patch.data)).length
        )
          return;
        return { event: { type: 'evolution.updated', ref: key, ...patch } };
      }
      if (kind === 'calls') return this.receipt(index, key, record);
      if (kind === 'call-attempts') {
        const attemptId = attemptKey(record);
        if (!index.attempts.has(attemptId))
          throw new Error('Cannot archive an unknown attempt');
        return { event: { type: 'attempt.archived', attemptId, ref: key } };
      }
      if (kind === 'budgets' || kind === 'checkpoints') {
        const pending = kind === 'checkpoints' ? this.pendingEntry : undefined;
        const recover =
          pending &&
          index.state.get('definitions')?.trackProgress &&
          pending.key === this.id + '.' + (Number(record.entries) - 1);
        return {
          event: {
            type:
              kind === 'budgets' ? 'budget.restored' : 'checkpoint.published',
            state: kind,
            ...delta(index.state.get(kind), record),
            ...(recover && pending
              ? {
                  entryKey: pending.key,
                  entryBackup: await this.backup(pending.record),
                }
              : {}),
          },
        };
      }
      if (
        kind === 'definitions' ||
        kind === 'activations' ||
        kind === 'watchdog'
      ) {
        const first = kind === 'definitions' && !index.state.has(kind);
        const file = first ? 'experiment' : String(seq);
        await atomic(
          first
            ? join(this.directory, 'experiment.json')
            : join(this.directory, 'runtime', kind, file + '.json'),
          record,
        );
        const type =
          kind === 'definitions'
            ? 'definition.locked'
            : kind === 'activations'
              ? 'activation.changed'
              : 'watchdog.incident';
        return {
          event: {
            type,
            state: kind,
            data: {
              file,
              ...(kind === 'definitions' && record.reflection
                ? { trackProgress: true }
                : {}),
              ...(kind === 'activations' &&
              typeof record.reflectionRevisionRef === 'string'
                ? { recovery: await this.backup(record) }
                : {}),
            },
            ...(kind === 'definitions' && record.retry
              ? {
                  previousDefinition:
                    object(record.retry).previousDefinition ?? null,
                }
              : {}),
            ...(kind === 'activations'
              ? { activationId: record.activationId ?? null }
              : {}),
          },
        };
      }
      const path = this.path(kind, key);
      const type = string(publications.get(kind));
      if (index.objects.get(kind)?.has(key)) {
        if (
          canonical(await committed(kind + ' record ' + key, read(path))) !==
          canonical(record)
        )
          throw new Error('Immutable ' + kind + ' cannot be overwritten');
        return;
      }
      const callId = links?.callId ?? record.callId;
      const call =
        typeof callId === 'string' ? index.calls.get(callId) : undefined;
      await atomic(path, record);
      return {
        event: {
          type,
          collection: kind,
          ref: key,
          ...(call ? { attemptId: attemptKey(call) } : {}),
          ...(kind === 'candidates'
            ? { parentRef: record.parentRef ?? null }
            : {}),
          ...(kind === 'measurements'
            ? {
                candidateRef: record.candidateRef ?? null,
                startedAt: record.startedAt ?? null,
                ...(typeof record.status === 'string' &&
                  typeof record.coverage === 'string' && {
                    status: record.status,
                    coverage: record.coverage,
                  }),
                ...(links?.itemCount !== undefined
                  ? {
                      itemCount: links.itemCount,
                      hasMetrics:
                        Object.keys(object(record.metrics)).length > 0,
                    }
                  : {}),
              }
            : {}),
        },
      };
    });
  }
  async *scan(kind: string): AsyncGenerator<JsonObject> {
    if (kind === 'evolution-runs') {
      const index = await this.history.snapshot();
      for (const [ref, record] of [...index.runs])
        yield await this.evolution(ref, record);
      return;
    }
    if (kind === 'definition-attempts') {
      const index = await this.history.snapshot();
      for (const ref of [...index.definitions.keys()])
        yield await this.read(kind, ref);
      return;
    }
    if (kind === 'calls' || kind === 'call-attempts') {
      const index = await this.history.snapshot();
      for (const value of [
        ...(kind === 'calls' ? index.calls : index.archives).values(),
      ])
        yield await this.expand(value);
      return;
    }
    if (publications.has(kind)) {
      const index = await this.history.snapshot();
      const refs = index.objects.get(kind);
      if (refs)
        for (const key of [...refs.keys()].sort())
          yield await this.published(index, kind, key);
      return;
    }
    if (byExperiment.has(kind)) {
      try {
        yield await this.read(kind, this.id);
      } catch (error) {
        if (!absent(error)) throw error;
      }
      return;
    }
    const folder = folders.get(kind);
    if (!folder) {
      yield* this.runtime.scan(kind);
      return;
    }
    const files = new FileFacts(join(this.directory, folder, '..'));
    for await (const entry of files.scan(folder.split('/').pop()!))
      yield kind === 'checkpoint-entries'
        ? await this.expandCheckpoint(entry)
        : entry;
  }
  async list(kind: string): Promise<JsonObject[]> {
    const rows: JsonObject[] = [];
    for await (const item of this.scan(kind)) rows.push(item);
    return rows;
  }
}

export type JournalReader = Pick<
  ExperimentFiles,
  | 'index'
  | 'attempt'
  | 'published'
  | 'overview'
  | 'result'
  | 'read'
  | 'list'
  | 'scan'
>;
export interface ObservationStore
  extends Pick<FactStore, 'read' | 'list' | 'scan'> {
  forExperiment?(id: string): JournalReader;
  catalog?(): Promise<JsonObject[]>;
}
export function scopeFacts(
  facts: FactStore & Partial<Pick<ExperimentStore, 'forExperiment'>>,
  id: string,
): ScopedStore {
  return facts.forExperiment?.(id) ?? facts;
}
