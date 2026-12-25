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

import { ExperimentRecords } from '../../src/runtime/storage/experiment-records.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RuntimeContext,
  type FactStore,
  type JsonObject,
} from '../../src/contracts/index.js';
import { BudgetLedger } from '../../src/runtime/manager/budget.js';

test('a failed budget fact write does not consume a charge before a successful retry', async () => {
  let fail = true;
  let saved: JsonObject = {};
  const facts: FactStore = {
    async read() {
      return saved;
    },
    async list() {
      return [saved];
    },
    async write(_kind, _id, value) {
      if (fail) {
        fail = false;
        throw new Error('budget storage unavailable');
      }
      saved = structuredClone(value);
    },
  };
  const ledger = new BudgetLedger(
    new ExperimentRecords('test', facts),
    { operations: 1 },
    () => {},
  );
  const context = new RuntimeContext();
  await assert.rejects(
    ledger.charge('operations', 1, context),
    /storage unavailable/,
  );
  assert.deepEqual(ledger.usage, {});
  await ledger.charge('operations', 1, context);
  assert.equal(ledger.usage.operations, 1);
  assert.equal(saved.operations, 1);
});

test('cleanup operations can be charged after the business scope expires', async () => {
  let saved: JsonObject = {};
  const facts: FactStore = {
    async read() {
      return saved;
    },
    async list() {
      return [saved];
    },
    async write(_kind, _id, value) {
      saved = structuredClone(value);
    },
  };
  const ledger = new BudgetLedger(
    new ExperimentRecords('test', facts),
    { operations: 1 },
    () => {},
  );
  const signal = AbortSignal.abort(new Error('Evolution deadline expired'));
  const context = new RuntimeContext().extend({
    signal,
    cleanup: new AbortController().signal,
    scope: { id: 'evolution', signal, limits: {} },
  });

  await ledger.charge(
    'operations',
    1,
    context.extend({ signal: context.cleanup }),
  );

  assert.deepEqual(ledger.usage, { operations: 1 });
  assert.deepEqual(saved, {
    operations: 1,
    scopes: { evolution: { operations: 1 } },
  });
});
