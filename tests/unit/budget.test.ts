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
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import {
  RuntimeContext,
  type FactStore,
  type JsonObject,
} from '../../src/contracts/index.js';
import { BudgetLedger } from '../../src/runtime/manager/budget.js';
import { object, string } from '../../src/shared/json.js';
import { managerFixture } from '../helpers/manager-fixture.js';
import { judge, protocol } from '../helpers/official-evaluation.js';

for (const overrun of [false, true]) {
  test(
    'The last operation can release its instance even on a subsequent overrun: ' +
      overrun,
    async (t) => {
      const released: string[] = [];
      const f = await managerFixture(
        (ctx) =>
          ctx.withInstance('candidate-test', 'local', async () => {
            if (overrun) await ctx.charge('operations', 1);
            return { selected: true };
          }),
        {
          budget: { operations: 3 },
          instanceActions: {
            async acquire({ instanceId }) {
              return { action: 'acquire', instanceId, execution: {} };
            },
            async release({ instanceId }, ctx) {
              ctx.signal.throwIfAborted();
              released.push(instanceId);
              return { action: 'release', instanceId, status: 'released' };
            },
          },
        },
      );
      t.after(f.dispose);
      if (overrun) await assert.rejects(f.run(), /Budget exceeded: operations/);
      else assert.deepEqual((await f.run()).output, { selected: true });
      const records = f.manager.records('test');
      const calls = await records.list('calls');
      const acquired = calls.find((call) => call.path === 'acquire')!;
      assert.deepEqual(released, [object(acquired.input).instanceId]);
      assert.equal(
        calls.find((call) => call.path === 'release')?.status,
        'succeeded',
      );
      assert.equal((await records.read('budgets', 'test')).operations, 3);
    },
  );
}

test('An acceptance child denied by the operation limit leaves the Policy result intact', async (t) => {
  const f = await managerFixture(async () => ({}), {
    budget: { operations: 2 },
    policy: {
      body: 'return {candidateRef:ctx.application.initialCandidate,selected:true};',
    },
    instanceActions: {
      async acquire() {
        throw new Error('Acquisition must not execute');
      },
      async release() {
        throw new Error('No instance to release after rejected admission');
      },
    },
    plugins: [
      {
        ...judge([]),
        async create() {
          return {
            async execute(raw, ctx) {
              return ctx.withInstance(
                string(object(raw).candidateRef),
                'local',
                async () => ({}),
              );
            },
            async dispose() {},
          };
        },
      },
    ],
  });
  t.after(f.dispose);
  const file = join(f.manager.rootDirectory, 'recipe.yaml');
  await writeFile(
    file,
    stringify({
      ...object(parse(await readFile(file, 'utf8'))),
      evaluationProtocol: protocol(),
    }),
  );
  const result = await f.run();
  assert.equal(result.status, 'succeeded');
  assert.equal(object(result.output).selected, true);
  assert.equal(object(result.usage).operations, 2);
  assert.equal(object(result.official).status, 'failed');
  assert.match(
    JSON.stringify(object(result.official).reports),
    /Budget exceeded: operations/,
  );
});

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
