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

import { ExperimentFiles } from '../../src/runtime/storage/experiments.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { writeFile } from 'node:fs/promises';
import { stringify } from 'yaml';
import { join } from 'node:path';
import {
  memoryContract,
  reflectionContract,
  type JsonObject,
  type OperationDefinition,
  type RuntimeContext,
} from '../../src/contracts/index.js';
import { object, string } from '../../src/shared/json.js';
import { managerFixture as baseFixture } from '../helpers/manager-fixture.js';
import { registerMemory, scriptedAgent } from '../helpers/memory-agent.js';

function generator(
  execute: (input: JsonObject, ctx: RuntimeContext) => Promise<JsonObject>,
): OperationDefinition {
  return {
    id: 'test.memory',
    contract: memoryContract,
    configSchema: { type: 'object' },
    async create() {
      return {
        execute: (input, ctx) => execute(object(input), ctx),
        async dispose() {},
      };
    },
  };
}
const memory: JsonObject = {
  trigger: { on: 'session-completed', every: 1 },
  implementation: { ref: 'test.memory' },
  evidence: { includeSteps: ['deliver'] },
};
function policy(settings: JsonObject): JsonObject {
  return {
    defaults: { memory: settings, reflection: false },
    body: `
      for (let i = 0; i < 3; i++) {
        await ctx.session.run('search', () => ctx.step('deliver', () => ctx.invoke('driver', {})));
      }
      return {};`,
  };
}
async function managerFixture(
  run: Parameters<typeof baseFixture>[0],
  options: NonNullable<Parameters<typeof baseFixture>[1]> & {
    policy: JsonObject;
  },
): ReturnType<typeof baseFixture> {
  const defaults = object(options.policy.defaults);
  const fixture = await baseFixture(run, {
    ...options,
    policy: {
      ...options.policy,
      defaults: { reflection: false, memory: { configFile: './memory.yaml' } },
    },
  });
  await writeFile(
    join(fixture.manager.rootDirectory, 'memory.yaml'),
    stringify(defaults.memory),
  );
  return fixture;
}
test('global cancellation, budget exhaustion, and ledger failures stop evolution', async (t) => {
  for (const mode of ['cancel', 'global', 'ledger'])
    await t.test(mode, async (t) => {
      const controller = new AbortController();
      let generations = 0;
      const fixture = await managerFixture(async () => ({}), {
        plugins: [
          generator(async (_input, ctx) => {
            generations++;
            if (mode === 'cancel') {
              controller.abort(new Error('cancelled experiment'));
              ctx.signal.throwIfAborted();
            }
            await ctx.charge('customUnits', 1);
            throw new Error('Unexpected admission');
          }),
        ],
        budget: { customUnits: mode === 'global' ? 0 : 1 },
        policy: policy(memory),
      });
      t.after(() => fixture.dispose());
      const { manager } = fixture,
        path = join(manager.rootDirectory, 'recipe.yaml');
      if (mode === 'ledger') {
        const records = manager.records('test');
        assert.ok(records instanceof ExperimentFiles);
        const charge = records.charge.bind(records);
        t.mock.method(
          records,
          'charge',
          async (...args: Parameters<typeof charge>) => {
            if (args[0] === 'customUnits')
              throw new Error('ledger unavailable');
            await charge(...args);
          },
        );
      }
      await assert.rejects(
        manager.run(path, { id: 'test', signal: controller.signal }),
        mode === 'cancel'
          ? /cancelled/
          : mode === 'global'
            ? /Budget exceeded: customUnits/
            : /ledger unavailable/,
      );
      assert.equal(generations, 1);
      assert.equal(
        (await manager.get('test')).status,
        mode === 'cancel' ? 'cancelled' : 'failed',
      );
    });
});

test('an evolution deadline permits the next step while the generator lease drains', async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let deliveries = 0;
  const fixture = await managerFixture(
    async () => {
      if (++deliveries === 2) release();
      return {};
    },
    {
      plugins: [
        generator(async () => {
          await gate;
          return {
            status: 'no-change',
            reason: 'Done',
            taskCount: 0,
            findingCount: 0,
            globalMemoryVersion: null,
            warnings: [],
          };
        }),
      ],
      policy: {
        defaults: {
          memory: {
            ...memory,
            budget: { timeoutSeconds: 1 },
          },
        },
        body: `
          await ctx.session.run('search', () => ctx.step('deliver', () => ctx.invoke('driver', {})));
          await ctx.step('next', () => ctx.invoke('driver', {}));
          return {};`,
      },
    },
  );
  t.after(async () => {
    release();
    await fixture.dispose();
  });
  const result = await fixture.run();
  assert.equal(deliveries, 2);
  assert.equal(object(result.evolution).memoryLibrary, 'default');
  // Policy completion can invoke Memory again, and the store does not order calls by time.
  const run = (await fixture.manager.facts.list('evolution-runs')).find(
    (entry) => String(entry.stepPath).includes('@session-completed'),
  );
  assert.ok(typeof run?.callId === 'string');
  assert.equal(run.status, 'rejected');
  const receipt = await fixture.manager.facts.read('calls', run.callId);
  assert.equal(receipt.bindingId, '_memory');
  assert.equal(receipt.status, 'cancelled');
});

test('Memory refuses a publication without a verified draft and leaves the experiment runnable', async (t) => {
  const fixture = await managerFixture(async () => ({}), {
    plugins: [
      generator(async () => ({
        status: 'updated',
        reason: 'Unverified publication',
        taskCount: 1,
        findingCount: 1,
        globalMemoryVersion: 'forged',
      })),
    ],
    policy: policy(memory),
  });
  t.after(() => fixture.dispose());
  const result = await fixture.run();
  assert.equal(result.status, 'succeeded');
  const attempts = await fixture.manager.facts.list('evolution-runs');
  assert.equal(
    attempts.filter((attempt) =>
      String(attempt.stepPath).includes('@session-completed'),
    ).length,
    3,
  );
  assert.equal(
    attempts.filter((attempt) =>
      String(attempt.stepPath).includes('@policy-completed'),
    ).length,
    1,
  );
  for (const attempt of attempts) {
    assert.equal(attempt.status, 'rejected');
    assert.match(String(attempt.reason), /Missing verified/);
  }
});

test('A review with an Agent requires room for the owner and its Agent before starting', async (t) => {
  const f = await baseFixture(async () => ({ selected: true }), {
    budget: { operations: 3 },
    register: registerMemory,
    bindings: { backend: { plugin: 'test.backend', config: {} } },
    plugins: [
      scriptedAgent(async () => {
        throw new Error('Agent should not run');
      }),
    ],
    policy: { defaults: { memory: true } },
  });
  t.after(f.dispose);
  const result = await f.run();
  assert.deepEqual(result.output, { selected: true });
  assert.equal(object(result.usage).operations, 2);
  const records = f.manager.records('test');
  assert.equal(
    (await records.list('calls')).some((c) => c.bindingId === '_memory'),
    false,
  );
  const [run] = await records.list('evolution-runs');
  assert.equal(run?.kind, 'memory');
  assert.equal(run.status, 'skipped');
  assert.match(string(run.reason), /budget/i);
});

for (const operations of [2, 3]) {
  test(
    'Reflection cannot consume unavailable operations or fail the delivered result at limit ' +
      operations,
    async (t) => {
      let generated = 0;
      const f = await baseFixture(async () => ({ selected: true }), {
        budget: { operations },
        reflection: { configFile: './reflection.yaml' },
        policy: {
          body: `return ctx.session.run('work',()=>ctx.invoke('driver',{}));`,
        },
        plugins: [
          {
            id: 'test.reflect',
            contract: reflectionContract,
            configSchema: { type: 'object' },
            async create() {
              return {
                async execute(_input, ctx) {
                  generated++;
                  await ctx.charge('operations', 1);
                  throw new Error('Unexpected charge');
                },
                async dispose() {},
              };
            },
          },
        ],
      });
      t.after(f.dispose);
      await writeFile(
        join(f.manager.rootDirectory, 'reflection.yaml'),
        'trigger: {on: session-completed, every: 1}\nimplementation: {ref: test.reflect}\n',
      );
      const result = await f.run();
      assert.deepEqual(result.output, { selected: true });
      assert.equal(object(result.usage).operations, operations);
      assert.equal(generated, operations - 2);
      const [run] = await f.manager.records('test').list('evolution-runs');
      assert.equal(run?.status, 'skipped');
      assert.match(string(run.reason), /budget/i);
    },
  );
}
