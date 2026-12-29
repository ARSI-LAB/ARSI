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
  ExperimentRecords,
  OperationCharge,
} from '../storage/experiment-records.js';
import type { JsonObject, RuntimeContext } from '../../contracts/index.js';
import { object } from '../../shared/json.js';

export class ExperimentBudgetExceeded extends Error {
  override readonly name = 'ExperimentBudgetExceeded';

  constructor(readonly metric: string) {
    super(
      metric === 'elapsedWallMs'
        ? 'Experiment wall-time budget exceeded'
        : `Budget exceeded: ${metric}`,
    );
  }
}

export interface InstanceAdmission {
  action: 'acquire' | 'release';
  instanceId: string;
}

interface BudgetSnapshot {
  usage: Record<string, number>;
  scopes: Record<string, Record<string, number>>;
}

function counts(value: JsonObject, label: string): Record<string, number> {
  const result: Record<string, number> = {};
  for (const [metric, count] of Object.entries(value)) {
    if (typeof count !== 'number' || !Number.isFinite(count) || count < 0)
      throw new Error(
        `${label}.${metric}: expected a nonnegative finite number`,
      );
    result[metric] = count;
  }
  return result;
}

/** Serializes charges and owns the persisted experiment and runtime evolution counters. */
export class BudgetLedger {
  private snapshot: BudgetSnapshot = { usage: {}, scopes: {} };
  private pending = Promise.resolve();
  private readonly releases = new Set<string>();
  constructor(
    private readonly records:
      | Pick<ExperimentRecords, 'recordUsage'>
      | undefined,
    private readonly limits: Record<string, number>,
    private readonly fail: (error: unknown) => void,
  ) {}

  get usage(): Record<string, number> {
    return { ...this.snapshot.usage };
  }

  restore(saved: JsonObject): void {
    const { scopes = {}, ...usage } = saved;
    Object.assign(this.snapshot.usage, counts(usage, 'Budget'));
    for (const [id, value] of Object.entries(object(scopes)))
      this.snapshot.scopes[id] = counts(object(value), `Budget.scopes.${id}`);
  }

  admit(
    context: RuntimeContext,
    publish: (operation?: OperationCharge) => Promise<void>,
    instance?: InstanceAdmission,
  ): Promise<void> {
    // Independent executions publish receipts but keep their charges in this ledger.
    return this.debit(
      'operations',
      1,
      context,
      (operation) => publish(this.records ? operation : undefined),
      instance,
    );
  }

  /** A veto after admission but before dispatch leaves no instance to release. */
  cancelRelease(instanceId: string): void {
    this.releases.delete(instanceId);
  }

  charge(
    metric: string,
    amount: number,
    context: RuntimeContext,
  ): Promise<void> {
    return this.debit(metric, amount, context, async ({ scope, counters }) =>
      this.records?.recordUsage(
        metric,
        amount,
        context.callId,
        scope,
        context.idempotencyKey,
        counters,
      ),
    );
  }

  private async debit(
    metric: string,
    amount: number,
    context: RuntimeContext,
    publish: (operation: OperationCharge) => Promise<void>,
    instance?: InstanceAdmission,
  ): Promise<void> {
    if (metric === 'scopes')
      throw new Error('Budget metric "scopes" is reserved for scoped counters');
    if (!Number.isFinite(amount) || amount < 0)
      throw new Error('Invalid budget charge');
    const job = this.pending.then(async () => {
      const next = (this.snapshot.usage[metric] ?? 0) + amount;
      const limit = this.limits[metric];
      // A dispatched acquisition must leave room for its own cleanup. Check
      // this inside the same queue as all other charges, including nested calls.
      let reserved = metric === 'operations' ? this.releases.size : 0;
      if (instance?.action === 'acquire') reserved++;
      if (
        instance?.action === 'release' &&
        this.releases.has(instance.instanceId)
      )
        reserved--;
      if (limit !== undefined && next + reserved > limit) {
        const error = new ExperimentBudgetExceeded(metric);
        this.fail(error);
        throw error;
      }
      const staged: BudgetSnapshot = {
        usage: { ...this.snapshot.usage, [metric]: next },
        scopes: { ...this.snapshot.scopes },
      };
      const scope = context.scope;
      if (scope) {
        const state = this.snapshot.scopes[scope.id] ?? {};
        const count = (state[metric] ?? 0) + amount;
        staged.scopes[scope.id] = { ...state, [metric]: count };
      }
      try {
        await publish({
          scope: scope?.id,
          counters: { ...staged.usage, scopes: staged.scopes },
        });
      } catch (error) {
        this.fail(error);
        throw error;
      }
      if (instance?.action === 'acquire')
        this.releases.add(instance.instanceId);
      if (instance?.action === 'release')
        this.releases.delete(instance.instanceId);
      this.snapshot = staged;
    });
    this.pending = job.catch(() => {});
    await job;
  }
}
