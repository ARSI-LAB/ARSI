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
import {
  digest,
  object,
  string,
  strings,
  unknownKeys,
} from '../../shared/json.js';
import type { ItemResult, StepResult } from './steps.js';

export interface PolicyCheckpointChange {
  identity: string;
  kind: 'step' | 'boundary';
  stateWrite?: true;
  path: string;
  value: JsonValue;
}
export class MissingStateCheckpoint extends Error {
  constructor(
    readonly path: string,
    readonly snapshotRef: string,
    cause: unknown,
  ) {
    super('Unavailable committed State checkpoint: ' + path, { cause });
  }
}

export interface IncrementalPolicyCheckpoint {
  /** A missing pure State step requires replay of its enclosing blocks from earlier checkpoints. */
  needsStateReplay?(path: string): boolean;
  assertStateRecovered?(): void;
  /** Resolves only after the entry and its commit pointer are durable. */
  append(change: PolicyCheckpointChange): Promise<void>;
}
export const checkpointVersion = 'rsi.policy-checkpoint/v1';
export function readPolicyCheckpoint(
  value: JsonObject,
  identity?: string,
): { journal: JsonObject; boundaries: JsonObject } {
  if (value.schemaVersion !== checkpointVersion)
    throw new Error('Policy checkpoint format is unsupported');
  unknownKeys(
    value,
    ['schemaVersion', 'identity', 'journal', 'boundaries'],
    'Policy checkpoint',
  );
  string(value.identity, 'checkpoint.identity');
  if (identity !== undefined && value.identity !== identity)
    throw new Error('Policy checkpoint identity differs from locked inputs');
  const journal = structuredClone(object(value.journal, 'checkpoint.journal'));
  const boundaries = structuredClone(
    object(value.boundaries, 'checkpoint.boundaries'),
  );
  for (const [path, raw] of Object.entries(journal))
    validateCheckpointStep(path, raw);
  for (const [path, complete] of Object.entries(boundaries))
    validateCheckpointBoundary(path, complete);
  return { journal, boundaries };
}

export function validateCheckpointStep(path: string, raw: JsonValue): void {
  if (!path.startsWith('steps/'))
    throw new Error(`checkpoint.journal: invalid step path ${path}`);
  const record = object(raw, `checkpoint.journal.${path}`);
  unknownKeys(
    record,
    ['result', 'patch', 'sources', 'fieldSources'],
    `checkpoint.journal.${path}`,
  );
  if (record.sources !== undefined) strings(record.sources);
  if (record.fieldSources !== undefined)
    for (const entry of Object.values(object(record.fieldSources)))
      strings(entry);
  object(record.patch, 'checkpoint.patch');
  readStepResult(record.result);
}

function readItemResult(result: JsonObject): ItemResult {
  if (result.kind === 'completed') {
    unknownKeys(result, ['kind', 'output'], 'checkpoint.result');
    if (result.output === undefined)
      throw new Error('checkpoint.result.output is required');
    return { kind: 'completed', output: result.output };
  }
  if (result.kind === 'unavailable') {
    unknownKeys(result, ['kind', 'reason'], 'checkpoint.result');
    return {
      kind: 'unavailable',
      reason: string(result.reason, 'checkpoint.result.reason'),
    };
  }
  throw new Error('checkpoint.result.kind is invalid');
}

export function readStepResult(raw: JsonValue | undefined): StepResult {
  const result = object(raw, 'checkpoint.result');
  if (result.kind === 'partial') {
    unknownKeys(result, ['kind', 'items'], 'checkpoint.result');
    if (!Array.isArray(result.items))
      throw new Error('checkpoint.result.items must be an array');
    return {
      kind: 'partial',
      items: result.items.map((item) => readItemResult(object(item))),
    };
  }
  if (result.kind === 'break' || result.kind === 'continue') {
    unknownKeys(result, ['kind'], 'checkpoint.result');
    return { kind: result.kind };
  }
  return readItemResult(result);
}

export function validateCheckpointBoundary(
  path: string,
  complete: JsonValue,
): void {
  if (
    typeof complete !== 'boolean' ||
    (path !== 'policy-completed' &&
      !/^steps\/.+\/(iteration-\d+|@step-starting|@step-completed|@loop-completed)$/.test(
        path,
      ))
  )
    throw new Error(`checkpoint.boundaries: invalid boundary ${path}`);
}

const headVersion = 'rsi.policy-checkpoint/v2';

function missing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

/** One Manager execution owns each adapter. Entry facts precede their atomic commit head. */
export class PolicyCheckpoints implements IncrementalPolicyCheckpoint {
  private entries = 0;
  private readonly missingState = new Map<
    string,
    { sequence: number; snapshotRef: string }
  >();
  assertStateRecovered(): void {
    if (this.missingState.size)
      throw new Error(
        'Cannot start new work before verifying the missing State checkpoint',
      );
  }
  needsStateReplay(path: string): boolean {
    for (const missing of this.missingState.keys())
      if (missing.startsWith(path + '/')) return true;
    return false;
  }
  private identity: string | undefined;
  private baseline: JsonObject | undefined;
  private hasBaseline = false;
  private initialized = false;
  private queue = Promise.resolve();

  constructor(
    private readonly facts: FactStore,
    private readonly id: string,
  ) {}

  /** Reconstructs the committed prefix; an orphan beyond the head remains uncommitted. */
  async restore(recoverState = false): Promise<JsonObject | undefined> {
    let head: JsonObject;
    try {
      head = await this.facts.read('checkpoints', this.id);
    } catch (error) {
      if (!missing(error)) throw error;
      this.entries = 0;
      this.identity = undefined;
      this.baseline = undefined;
      this.hasBaseline = false;
      this.initialized = true;
      return undefined;
    }
    if (head.schemaVersion === checkpointVersion) {
      readPolicyCheckpoint(head);
      this.identity = string(head.identity, 'checkpoint.identity');
      this.entries = 0;
      this.baseline = structuredClone(head);
      this.hasBaseline = true;
      this.initialized = true;
      return structuredClone(head);
    }
    unknownKeys(
      head,
      ['schemaVersion', 'identity', 'entries', 'baseline'],
      'checkpoint head',
    );
    if (head.schemaVersion !== headVersion)
      throw new Error('Policy checkpoint format is unsupported');
    const identity = string(head.identity, 'checkpoint head.identity');
    const entries = head.entries;
    if (
      typeof entries !== 'number' ||
      !Number.isSafeInteger(entries) ||
      entries < 1
    )
      throw new Error(
        'checkpoint head.entries must be a positive safe integer',
      );
    if (typeof head.baseline !== 'boolean')
      throw new Error('checkpoint head.baseline must be boolean');
    let journal: JsonObject = {};
    let boundaries: JsonObject = {};
    if (head.baseline) {
      const snapshot = await this.facts.read(
        'checkpoint-entries',
        `${this.id}.baseline`,
      );
      ({ journal, boundaries } = readPolicyCheckpoint(snapshot, identity));
    }
    for (let sequence = 0; sequence < entries; sequence++) {
      let entry: JsonObject;
      try {
        entry = await this.facts.read(
          'checkpoint-entries',
          `${this.id}.${sequence}`,
        );
      } catch (error) {
        if (!recoverState || !(error instanceof MissingStateCheckpoint))
          throw error;
        if (this.missingState.has(error.path))
          throw new Error('Duplicate missing State checkpoint');
        this.missingState.set(error.path, {
          sequence,
          snapshotRef: error.snapshotRef,
        });
        continue;
      }
      unknownKeys(
        entry,
        ['identity', 'sequence', 'kind', 'path', 'value', 'stateWrite'],
        'checkpoint entry',
      );
      if (entry.identity !== identity || entry.sequence !== sequence)
        throw new Error(
          'Policy checkpoint entry identity or sequence mismatch',
        );
      const path = string(entry.path, 'checkpoint entry.path');
      if (entry.value === undefined)
        throw new Error('checkpoint entry.value is required');
      if (entry.kind === 'step') {
        validateCheckpointStep(path, entry.value);
        journal[path] = entry.value;
      } else if (entry.kind === 'boundary') {
        validateCheckpointBoundary(path, entry.value);
        boundaries[path] = entry.value;
      } else throw new Error('checkpoint entry.kind is invalid');
    }
    const snapshot = {
      schemaVersion: checkpointVersion,
      identity,
      journal,
      boundaries,
    };
    readPolicyCheckpoint(snapshot, identity);
    this.identity = identity;
    this.entries = entries;
    this.hasBaseline = head.baseline;
    this.baseline = undefined;
    this.initialized = true;
    return snapshot;
  }

  async restoreOrdered(): Promise<JsonObject | undefined> {
    const snapshot = await this.restore();
    // Legacy snapshot journals were sorted by path when serialized.
    return this.hasBaseline ? undefined : snapshot;
  }

  /** One serial writer per capability. A pending boundary can be delivered again after a restart. */
  async triggerHit(
    kind: 'memory' | 'reflection',
    boundary: string,
    generation?: string,
  ): Promise<number> {
    const collection = 'policy-trigger-checkpoints';
    const key = `${this.id}.${kind}`;
    let count = 0;
    try {
      const prior = await this.facts.read(collection, key);
      if (
        prior.experimentId !== this.id ||
        prior.kind !== kind ||
        typeof prior.boundary !== 'string' ||
        typeof prior.hits !== 'number' ||
        !Number.isSafeInteger(prior.hits) ||
        prior.hits < 1
      ) {
        throw new Error('Invalid Policy trigger checkpoint');
      }
      if (prior.boundary === boundary) return prior.hits;
      if (generation === prior.generation) count = prior.hits;
    } catch (error) {
      if (!missing(error)) throw error;
    }
    const hits = count + 1;
    await this.facts.write(collection, key, {
      experimentId: this.id,
      kind,
      boundary,
      ...(generation ? { generation } : {}),
      hits,
    });
    return hits;
  }

  async append(change: PolicyCheckpointChange): Promise<void> {
    const owned = structuredClone(change);
    string(owned.identity, 'checkpoint entry.identity');
    string(owned.path, 'checkpoint entry.path');
    if (owned.kind === 'step') validateCheckpointStep(owned.path, owned.value);
    else if (owned.kind === 'boundary')
      validateCheckpointBoundary(owned.path, owned.value);
    else throw new Error('checkpoint entry.kind is invalid');
    this.queue = this.queue.then(async () => {
      if (!this.initialized) await this.restore();
      if (this.identity !== undefined && this.identity !== owned.identity)
        throw new Error(
          'Policy checkpoint identity differs from locked inputs',
        );
      const lost = this.missingState.get(owned.path);
      if (lost) {
        const rebuilt = { ...owned, sequence: lost.sequence };
        if (
          !owned.stateWrite ||
          'artifact:' + digest(rebuilt) !== lost.snapshotRef
        )
          throw new Error(
            'State replay differs from the committed checkpoint: ' + owned.path,
          );
        await this.facts.write(
          'checkpoint-entries',
          `${this.id}.${lost.sequence}`,
          rebuilt,
        );
        this.missingState.delete(owned.path);
        return;
      }
      if (this.baseline) {
        await this.facts.write(
          'checkpoint-entries',
          `${this.id}.baseline`,
          this.baseline,
        );
      }
      const sequence = this.entries;
      await this.facts.write('checkpoint-entries', `${this.id}.${sequence}`, {
        ...owned,
        sequence,
      });
      await this.facts.write('checkpoints', this.id, {
        schemaVersion: headVersion,
        identity: owned.identity,
        entries: sequence + 1,
        baseline: this.hasBaseline,
      });
      this.entries = sequence + 1;
      this.identity = owned.identity;
      this.baseline = undefined;
    });
    await this.queue;
  }
}
