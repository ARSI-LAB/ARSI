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

import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import type { JsonObject, RuntimeContext } from '../../src/contracts/index.js';
import { object, string } from '../../src/shared/json.js';
import { PersistenceError } from '../../src/runtime/storage/persistence-error.js';
import { organize } from '../../src/runtime/evolution/memory-publication.js';
import {
  MemoryBudget,
  MemoryMeter,
} from '../../src/runtime/evolution/memory-meter.js';
import { memoryFixture } from '../helpers/memory-runtime.js';
import { messageData, submit } from '../helpers/memory-agent.js';
import { editLibrary } from '../../src/runtime/services/experience-library.js';

const task = {
  id: 'check',
  question: 'Check the evidence',
  sessions: ['default'],
};
async function finding(ctx: RuntimeContext) {
  const list = object(
    await ctx.callAgentTool('session_query', { binding: 'driver' }),
  );
  assert.ok(Array.isArray(list.items) && list.items.length);
  const { sessionId, id } = object(list.items[0]);
  const proof = object(
    await ctx.callAgentTool('session_query', { sessionId, id }),
  );
  return {
    finding: 'Confirmed receipt',
    conditions: { model: 'HSTU' },
    evidence: [string(proof.evidence)],
  };
}
function placement(data: JsonObject) {
  assert.ok(Array.isArray(data.findings));
  return {
    topics: [
      {
        id: 'I01',
        topic: 'Recovery',
        category: 'Runtime',
        summary: 'Verify original calls',
        findings: data.findings.map((item) => object(item).id!),
      },
    ],
    report: 'Recorded.',
  };
}

test('Lead can repair an invalid plan without delegating everything. An Analyzer must fetch its own evidence.', async (t) => {
  let leadProof: JsonObject = {};
  const f = await memoryFixture(
    t,
    async () => ({}),
    async (request, ctx) => {
      const data = messageData(request.message);
      if (data.overview) {
        const plan = { tasks: [task], findings: [] };
        for (const tasks of [
          [task, task],
          [{ ...task, sessions: ['foreign'] }],
          [{ ...task, question: ' ' }],
        ])
          await assert.rejects(
            ctx.callAgentTool('submit_result', { ...plan, tasks }),
          );
        leadProof = await finding(ctx);
        await assert.rejects(
          ctx.callAgentTool('submit_result', {
            ...plan,
            findings: [{ ...leadProof, conditions: {} }],
          }),
        );
        return submit(ctx, plan);
      }
      if (data.task) {
        await assert.rejects(
          ctx.callAgentTool('submit_result', { findings: [leadProof] }),
          /supporting/,
        );
        return submit(ctx, { findings: [await finding(ctx)] });
      }
      return submit(ctx, placement(data));
    },
    {},
    4,
  );
  assert.equal((await f.run()).status, 'succeeded');
  assert.equal(f.lib.snapshot().topics[0]?.observations.length, 1);
});

for (const cause of ['invalid', 'unknown', 'conflict']) {
  test(
    'An ' +
      cause +
      ' result cannot replace the existing library or advance a successful snapshot',
    async (t) => {
      let launches = 0;
      const f = await memoryFixture(
        t,
        async () => ({}),
        async (request, ctx) => {
          launches++;
          const data = messageData(request.message);
          if (cause === 'invalid')
            return { text: '{"tasks":[],"findings":[]}' };
          if (data.overview)
            return submit(ctx, { tasks: [task], findings: [] });
          if (cause === 'unknown')
            throw Object.assign(new Error('Unconfirmed cleanup'), {
              status: 'unknown',
            });
          if (data.task) return submit(ctx, { findings: [await finding(ctx)] });
          editLibrary(ctx.dataDirectory, {
            op: 'create',
            topic: 'Concurrent',
            first: { finding: 'Keep this' },
          });
          return submit(ctx, placement(data));
        },
        {},
        1,
      );
      editLibrary(f.manager.directory, {
        op: 'create',
        topic: 'Earlier',
        first: { finding: 'Original' },
      });
      assert.equal((await f.run()).status, 'succeeded');
      const [run] = await f.manager.records('test').list('evolution-runs');
      assert.equal(run.status, 'rejected', JSON.stringify(run));
      assert.deepEqual(
        f.lib
          .snapshot()
          .topics.map((t) => t.topic)
          .sort(),
        cause === 'conflict' ? ['Concurrent', 'Earlier'] : ['Earlier'],
      );
      assert.deepEqual(f.lib.head().receipts, {});
      const before = launches;
      await f.manager.run(join(f.manager.rootDirectory, 'recipe.yaml'), {
        id: 'test',
        resume: true,
      });
      assert.equal(launches, before);
    },
  );
}

test('An interrupted Analyzer resumes without repeating the business call or the completed Lead', async (t) => {
  let work = 0,
    leads = 0,
    analyses = 0,
    organizers = 0;
  const f = await memoryFixture(
    t,
    async () => ({ step: ++work }),
    async (request, ctx) => {
      const data = messageData(request.message);
      if (data.overview) {
        leads++;
        return submit(ctx, { tasks: [task], findings: [] });
      }
      if (data.task) {
        if (!analyses++)
          throw new PersistenceError(new Error('Interrupted stage'));
        return submit(ctx, { findings: [await finding(ctx)] });
      }
      organizers++;
      return submit(ctx, placement(data));
    },
    {},
    1,
  );
  await assert.rejects(f.run(), /Interrupted stage/);
  assert.equal(f.lib.head().version, null);
  await f.manager.run(join(f.manager.rootDirectory, 'recipe.yaml'), {
    id: 'test',
    resume: true,
  });
  const runs = await f.manager.records('test').list('evolution-runs');
  assert.equal(runs.length, 1);
  assert.equal(runs[0]!.status, 'updated', String(runs[0]!.reason));
  assert.deepEqual([work, leads, analyses, organizers], [1, 1, 2, 1]);
});

for (const mode of ['missing', 'over', 'enough']) {
  test(
    'Dreaming shares a single token budget across stages when reports are ' +
      mode,
    async (t) => {
      const events: string[] = [];
      const f = await memoryFixture(
        t,
        async () => ({}),
        async (request, ctx) => {
          const data = messageData(request.message);
          const role = data.overview
            ? 'lead'
            : data.task
              ? 'analyzer'
              : 'organizer';
          events.push(role);
          if (mode !== 'missing')
            for (const total of [3, 5, 5]) {
              ctx.event.emit('rsi/agent-observation', {
                runId: 'main',
                event: {
                  type: 'usage.reported',
                  usageId: 'session',
                  scope: 'session',
                  mode: 'cumulative',
                  values: { total: { totalTokens: total } },
                },
              });
            }
          if (data.overview)
            return submit(ctx, { tasks: [task], findings: [] });
          if (data.task) return submit(ctx, { findings: [await finding(ctx)] });
          return submit(ctx, placement(data));
        },
        { budget: { tokens: mode === 'over' ? 9 : 16 } },
        1,
      );
      await f.run();
      const records = f.manager.records('test');
      const [run] = await records.list('evolution-runs');
      assert.equal(
        run.status,
        mode === 'enough' ? 'updated' : 'rejected',
        String(run.reason),
      );
      assert.equal(run.unknownRounds, mode === 'missing' ? 1 : 0);
      assert.equal(
        run.knownTokens,
        mode === 'missing' ? 0 : mode === 'over' ? 10 : 15,
      );
      assert.equal(
        (await records.read('budgets', 'test')).memoryTokens ?? 0,
        run.knownTokens,
      );
      assert.ok(
        Array.isArray(run.stages) && run.stages.length === events.length,
      );
      assert.deepEqual(
        events,
        mode === 'missing'
          ? ['lead']
          : mode === 'over'
            ? ['lead', 'analyzer']
            : ['lead', 'analyzer', 'organizer'],
      );
      assert.equal(!!f.lib.head().version, mode === 'enough');
    },
  );
}
test('Token counting accounts for cached input, repeated usage notices, and incomplete reports', async (t) => {
  const f = await memoryFixture(
    t,
    async () => ({}),
    async () => ({ text: '' }),
    { dreaming: false },
    1,
  );
  const budget = new MemoryBudget(undefined),
    meter = new MemoryMeter(budget);
  const amounts: number[] = [];
  const ctx = f.manager.experimentContext('test').extend({
    async charge(_metric, n) {
      amounts.push(n);
    },
  });
  const samples: JsonObject[] = [
    { input: 4, output: 3, cacheRead: 5, cacheWrite: 2 },
    {
      usage: { input_tokens: 2, output_tokens: 1, cache_read_input_tokens: 3 },
    },
    { tokens: { input: 4, output: 1, cache: { read: 2 } } },
    { tokens: 4 },
    { total: 5 },
    { total_tokens: 6 },
    { cost: 1 },
  ];
  for (const [i, values] of samples.entries()) {
    for (let n = 0; n < 2; n++)
      meter.observe(
        {
          runId: 'test',
          event: {
            type: 'usage.reported',
            usageId: 'u' + i,
            mode: 'incremental',
            scope: 'step',
            values,
          },
        },
        1,
      );
    await meter.settle(ctx);
  }
  assert.deepEqual(amounts, [14, 6, 7, 4, 5, 6]);
  assert.equal(budget.unknownRounds, 1);
  assert.equal(budget.uncached, null);
  const native = new MemoryBudget(48_000);
  const session = new MemoryMeter(native);
  for (const [totalTokens, cachedInputTokens] of [
    [16000, 12000],
    [16000, 12000],
    [133456, 112055],
  ] as const)
    session.observe(
      {
        runId: 'main',
        event: {
          type: 'usage.reported',
          usageId: 'native:tokens',
          scope: 'session',
          mode: 'cumulative',
          values: { total: { totalTokens, cachedInputTokens } },
        },
      },
      1,
    );
  await session.settle(ctx);
  assert.equal(native.used, 133456);
  assert.equal(native.cached, 112055);
  assert.equal(native.uncached, 21401);
  assert.throws(() => native.check(), /exhausted/);
});

test('Organizer can rename, split and merge without rewriting the original evidence', () => {
  const date = '2026-12-27T00:00:00.000Z';
  const a = { id: 'F1', finding: 'Try', updatedAt: date, evidence: ['one'] };
  const b = {
    id: 'F2',
    finding: 'Counterexample',
    updatedAt: date,
    evidence: ['two'],
  };
  const initial = {
    categories: ['Old'],
    topics: [
      { id: 'I01', category: 'Old', topic: 'Latency', observations: [a, b] },
    ],
  };
  const target = {
    id: 'I02',
    category: 'New',
    topic: 'Tail',
    summary: 'P99',
    move: ['F2'],
    findings: [],
  };
  const renamed = {
    id: 'I01',
    category: 'New',
    topic: 'Mean',
    summary: 'Avg',
    findings: [],
  };
  const split = { categories: ['New'], topics: [renamed, target] };
  const state = organize(initial, split, [], date);
  assert.deepEqual(
    state.topics.map((t) => t.observations),
    [[a], [b]],
  );
  assert.deepEqual(initial.categories, ['Old']);
  assert.throws(() =>
    organize(state, { ...split, categories: ['Wrong'] }, [], date),
  );
  const combined = organize(
    state,
    { topics: [{ ...renamed, merge: ['I02'] }] },
    [],
    date,
  );
  assert.deepEqual(combined.topics[0].observations, [a, b]);
  assert.equal(combined.topics.length, 1);
  assert.equal(initial.topics[0].topic, 'Latency');
});
