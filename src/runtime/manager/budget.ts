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

/** Children inherit the origin of an independent call, even when leasing an Application instance. */
export const optionalWork = Symbol('Optional work');
export type BudgetContext = RuntimeContext & {
  [optionalWork]?: 'acceptance' | 'evolution';
};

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

  get remainingOperations(): number {
    return (
      (this.limits.operations ?? Infinity) -
      (this.snapshot.usage.operations ?? 0)
    );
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
  ): Promise<void> {
    // Independent executions publish receipts but keep their charges in this ledger.
    return this.debit('operations', 1, context, (operation) =>
      publish(this.records ? operation : undefined),
    );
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
    context: BudgetContext,
    publish: (operation: OperationCharge) => Promise<void>,
  ): Promise<void> {
    if (metric === 'scopes')
      throw new Error('Budget metric "scopes" is reserved for scoped counters');
    if (!Number.isFinite(amount) || amount < 0)
      throw new Error('Invalid budget charge');
    const job = this.pending.then(async () => {
      const next = (this.snapshot.usage[metric] ?? 0) + amount;
      const limit = this.limits[metric];
      if (limit !== undefined && next > limit) {
        const error = new ExperimentBudgetExceeded(metric);
        // A skipped assessment or review cannot replace the selected result.
        const work = context[optionalWork];
        if (!work || (work === 'evolution' && metric !== 'operations'))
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
      this.snapshot = staged;
    });
    this.pending = job.catch(() => {});
    await job;
  }
}
