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
import { join } from 'node:path';
import { test } from 'node:test';
import { defineContract } from '../../src/contracts/index.js';
import { managerFixture } from '../helpers/manager-fixture.js';
import { piDefinition } from '../../src/plugins/agent-pi/index.js';
import { registerMemory } from '../helpers/memory-agent.js';
import { memoryDefinition } from '../../src/plugins/memory-agent/index.js';
import { object } from '../../src/shared/json.js';

for (const priorStatus of ['unknown', 'running']) {
  test(
    'pending ' +
      priorStatus +
      ' Strategy operations must reconcile even if the checkpoint changes branches',
    async (t) => {
      let executions = 0;
      const f = await managerFixture(
        async () => {
          executions++;
          throw new Error('interrupted business operation');
        },
        {
          policy: {
            body: `
      if(ctx.state.prepared)return {branch:'resumed'};
      ctx.state.prepared=true;
      await ctx.checkpoint('prepared');
      return ctx.invoke('driver',{});`,
          },
        },
      );
      t.after(f.dispose);
      await assert.rejects(f.run(), /interrupted business operation/);
      const original = (await f.manager.facts.list('calls')).find(
        (row) => row.bindingId === 'driver',
      )!;
      assert.equal(original.status, 'failed');
      const id = String(original.callId);
      await f.manager.facts.write('calls', id, {
        ...original,
        status: priorStatus,
      });
      const resume = () =>
        f.manager.run(join(f.manager.rootDirectory, 'recipe.yaml'), {
          id: 'test',
          resume: true,
        });
      await assert.rejects(resume(), /unconfirmed outcome/);
      assert.equal(executions, 1);
      await f.manager.facts.write('calls', id, original);
      const result = await resume();
      assert.deepEqual(result.output, { branch: 'resumed' });
      assert.equal(executions, 1);
      assert.equal(object(result.usage).operations, 2);
    },
  );
}

test('retry continues cancelled and interrupted experiments using the sealed definition', async () => {
  const fixture = await managerFixture(async () => ({}));
  try {
    await fixture.run();
    const completed = await fixture.manager.get('test');
    let operations = Number(object(completed.usage).operations);
    for (const status of ['cancelled', 'running', 'failed']) {
      await fixture.manager.facts.write('experiments', 'test', {
        ...completed,
        status,
      });
      const result = await fixture.manager.run(String(completed.recipePath), {
        id: 'test',
        resume: true,
      });
      assert.equal(result.status, 'succeeded');
      assert.deepEqual(result.output, completed.output);
      assert.equal(object(result.usage).operations, ++operations);
    }
  } finally {
    await fixture.dispose();
  }
});

test('a restarted parent makes independent child calls and preserves completed samples', async () => {
  let childExecutions = 0;
  let parentExecutions = 0;
  const fixture = await managerFixture(
    async (context) => {
      const result = await context.invoke('child', {});
      if (++parentExecutions === 1)
        throw new Error('parent failed after child committed');
      return result;
    },
    {
      plugins: [
        {
          id: 'test.child',
          contract: defineContract({
            id: 'contract.test-child',
            input_schema: { type: 'object' },
            output_schema: { type: 'object' },
          }),
          configSchema: { type: 'object' },
          async create() {
            return {
              async execute() {
                return { execution: ++childExecutions };
              },
              async dispose() {},
            };
          },
        },
      ],
      bindings: { child: { plugin: 'test.child', config: {} } },
    },
  );
  try {
    await assert.rejects(fixture.run(), /parent failed/);
    const failed = await fixture.manager.get('test');
    const result = await fixture.manager.run(String(failed.recipePath), {
      id: 'test',
      resume: true,
    });
    assert.equal(result.status, 'succeeded');
    assert.deepEqual(result.output, { execution: 2 });
    assert.equal(parentExecutions, 2);
    assert.equal(childExecutions, 2);
    const children = (await fixture.manager.facts.list('calls')).filter(
      (row) => row.bindingId === 'child',
    );
    assert.equal(new Set(children.map((row) => row.callId)).size, 2);
    assert.equal(new Set(children.map((row) => row.parentCallId)).size, 2);
  } finally {
    await fixture.dispose();
  }
});

test('resume rejects earlier definition lock formats before modifying the experiment', async () => {
  const fixture = await managerFixture(async () => ({}));
  try {
    const recorded = await fixture.run();
    const definition = await fixture.manager.facts.read('definitions', 'test');
    const failed = { ...recorded, status: 'failed' };
    await fixture.manager.facts.write('experiments', 'test', failed);
    for (const version of [
      'rsi.definition-lock/v1',
      'rsi.definition-lock/v2',
      'rsi.definition-lock/v3',
    ]) {
      await fixture.manager.facts.write('definitions', 'test', {
        ...definition,
        schemaVersion: version,
      });
      await assert.rejects(
        fixture.manager.run(String(recorded.recipePath), {
          id: 'test',
          resume: true,
        }),
        /Unsupported experiment definition lock.*requires rsi\.definition-lock\/v4/,
      );
    }
    assert.deepEqual(await fixture.manager.get('test'), failed);
    assert.deepEqual(
      await fixture.manager.facts.list('definition-attempts'),
      [],
    );
  } finally {
    await fixture.dispose();
  }
});

test('resume rejects a different implementation of a locked Memory plugin', async () => {
  let unregister!: () => void;
  const fixture = await managerFixture(
    async () => {
      throw new Error('interrupt before completion');
    },
    {
      plugins: [piDefinition],
      register: (registry) => {
        unregister = registerMemory(registry);
      },
      policy: { defaults: { memory: true } },
    },
  );
  try {
    const { manager } = fixture;
    const { registry } = manager.options;
    await assert.rejects(fixture.run(), /interrupt before completion/);
    const failed = await manager.get('test');
    const definition = await manager.facts.read('definitions', 'test');
    assert.equal(object(definition.memory).plugin, memoryDefinition.id);
    const configSchema = object(structuredClone(memoryDefinition.configSchema));
    object(configSchema.properties).newOption = { type: 'boolean' };
    unregister();
    registry.registerOperation({ ...memoryDefinition, configSchema });
    await assert.rejects(
      manager.run(String(failed.recipePath), { id: 'test', resume: true }),
      /Locked runtime evolution implementation changed: memory\.experience/,
    );
    assert.deepEqual(await manager.get('test'), failed);
    assert.deepEqual(
      await manager.facts.read('definitions', 'test'),
      definition,
    );
    assert.deepEqual(await manager.facts.list('definition-attempts'), []);
  } finally {
    await fixture.dispose();
  }
});
