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

import { randomUUID } from 'node:crypto';
import type { FactStore, JsonObject } from '../../contracts/index.js';
import {
  canonical,
  freezeSnapshot,
  json,
  object,
  string,
  strings,
} from '../../shared/json.js';
import { optionalFact } from '../../shared/optional-fact.js';
import { PersistenceError } from '../storage/persistence-error.js';

export type StrategySnapshot = JsonObject & {
  revision: string;
  state: JsonObject;
  bindings: JsonObject;
  delivered: string[];
  completed: number;
};
export type PendingRevision = JsonObject & {
  id: string;
  parent: string;
  revision: string;
  sourceRef: string;
};
const version = 'rsi.strategy-head/v1';

function snapshot(value: unknown): StrategySnapshot {
  const v = object(value, 'Strategy checkpoint');
  if (
    typeof v.completed !== 'number' ||
    !Number.isSafeInteger(v.completed) ||
    v.completed < 0
  )
    throw new Error('Invalid Session completion count');
  return {
    ...v,
    revision: string(v.revision),
    state: object(v.state),
    bindings: object(v.bindings),
    delivered: strings(v.delivered),
    completed: v.completed,
  };
}
function proposal(value: unknown): PendingRevision {
  const v = object(value, 'Pending revision');
  return {
    ...v,
    id: string(v.id),
    parent: string(v.parent),
    revision: string(v.revision),
    sourceRef: string(v.sourceRef),
  };
}

/** Resolve submission receipts by operation ID. Revision contents can recur after rollback. */
export function strategySubmission(
  head: JsonObject | null,
  id: string,
): JsonObject | undefined {
  if (!head || head.schemaVersion !== version) return;
  const pending = head.pending && object(head.pending);
  if (pending && pending.id === id) return { ...pending, status: 'pending' };
  const decisions = head.decisions;
  if (
    decisions &&
    typeof decisions === 'object' &&
    !Array.isArray(decisions) &&
    Object.hasOwn(decisions, id)
  )
    return object(decisions[id]);
  // Older checkpoints may only retain the most recent decision.
  const last = head.decision && object(head.decision);
  if (last && last.id === id) return last;
}

/** A single writer under the experiment execution lock. Each decision is one journal event. */
export class StrategyHead {
  private record: JsonObject;
  private writing = false;
  constructor(
    saved: JsonObject | undefined,
    private readonly publish: (next: JsonObject) => Promise<void>,
  ) {
    if (saved) {
      if (saved.schemaVersion !== version)
        throw new Error('Legacy Policy checkpoints are read-only');
      const active = snapshot(saved.active);
      if (saved.pending && proposal(saved.pending).parent !== active.revision)
        throw new Error('Stale pending parent');
      if (saved.previous) snapshot(saved.previous);
    }
    this.record = freezeSnapshot(
      structuredClone(saved ?? { schemaVersion: version }),
    );
  }
  static async open(facts: FactStore, id: string): Promise<StrategyHead> {
    const read = () => optionalFact(facts, 'checkpoints', id);
    return new StrategyHead((await read()) ?? undefined, async (next) => {
      try {
        await facts.write('checkpoints', id, next);
      } catch (error) {
        const persisted = await read().catch(() => null);
        if (!persisted || canonical(persisted) !== canonical(next))
          throw new PersistenceError(error);
      }
    });
  }
  get active(): StrategySnapshot | undefined {
    return this.record.active ? snapshot(this.record.active) : undefined;
  }
  get pending(): PendingRevision | undefined {
    return this.record.pending ? proposal(this.record.pending) : undefined;
  }
  get previous(): StrategySnapshot | undefined {
    return this.record.previous ? snapshot(this.record.previous) : undefined;
  }
  get status(): JsonObject {
    return {
      revision: this.active?.revision ?? null,
      pending: this.pending?.revision ?? null,
      decision: this.record.decision ?? null,
    };
  }
  private async commit(change: JsonObject): Promise<void> {
    if (this.writing) throw new Error('Overlapping Strategy publications');
    const value = { ...this.record, ...change };
    json(value);
    const next = freezeSnapshot(structuredClone(value));
    this.writing = true;
    try {
      await this.publish(next);
      this.record = next;
    } finally {
      this.writing = false;
    }
  }
  async save(current: StrategySnapshot): Promise<void> {
    if (this.active && this.active.revision !== current.revision)
      throw new Error('Checkpoint belongs to another Revision');
    await this.commit({ active: snapshot(current) });
  }
  submission(id: string): PendingRevision | undefined {
    const receipt = strategySubmission(this.record, id);
    if (!receipt?.sourceRef) return;
    const { status: _status, at: _at, reason: _reason, ...submitted } = receipt;
    return proposal(submitted);
  }
  async submit(next: PendingRevision): Promise<void> {
    if (this.pending && canonical(this.pending) === canonical(next)) return;
    if (this.pending) throw new Error('A pending revision already exists');
    if (strategySubmission(this.record, next.id))
      throw new Error('Submission already settled: ' + next.id);
    if (next.parent !== this.active?.revision || next.parent === next.revision)
      throw new Error('Stale submission parent or unchanged revision');
    await this.commit({ pending: proposal(next) });
  }
  /** The decision, consumed proposal and matching checkpoint share one publication. */
  private async decide(
    decision: JsonObject,
    next?: StrategySnapshot,
  ): Promise<void> {
    const at = new Date().toISOString();
    const decisions = { ...object(this.record.decisions ?? {}) };
    const pending = this.pending;
    if (pending) {
      decisions[pending.id] = {
        ...pending,
        at,
        ...(decision.id === pending.id
          ? decision
          : {
              status: 'superseded',
              reason:
                decision.status === 'replaced'
                  ? 'Superseded by manual replacement'
                  : 'Superseded by rollback',
            }),
      };
    }
    if (!decision.id && next) {
      const id = 'manual-' + randomUUID();
      decisions[id] = {
        id,
        at,
        ...decision,
        parent: this.active!.revision,
        sourceRef: next.sourceRef ?? null,
      };
    }
    await this.commit({
      ...(next
        ? {
            active: snapshot(next),
            previous: decision.status === 'rolled-back' ? null : this.active!,
          }
        : {}),
      pending: null,
      decision,
      decisions,
    });
  }
  async reject(id: string, reason: string): Promise<void> {
    if (this.pending?.id !== id) throw new Error('Unknown pending revision');
    await this.decide({ id, status: 'rejected', reason });
  }
  async activate(id: string, next: StrategySnapshot): Promise<void> {
    if (
      !this.active ||
      this.pending?.id !== id ||
      this.pending.revision !== next.revision
    )
      throw new Error('Unknown pending revision');
    await this.decide(
      { id, status: 'activated', revision: next.revision },
      next,
    );
  }
  /** Manual recovery supersedes any pending proposal only once preparation succeeds. */
  async replace(parent: string, next: StrategySnapshot): Promise<void> {
    if (
      !this.active ||
      this.active.revision !== parent ||
      next.revision === parent
    )
      throw new Error('Invalid manual replacement parent');
    await this.decide({ status: 'replaced', revision: next.revision }, next);
  }
  async rollback(): Promise<void> {
    if (!this.previous) throw new Error('No previous Strategy checkpoint');
    await this.decide(
      { status: 'rolled-back', revision: this.previous.revision },
      this.previous,
    );
  }
}
