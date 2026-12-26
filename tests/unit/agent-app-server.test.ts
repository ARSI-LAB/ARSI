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

import test from 'node:test';
import assert from 'node:assert/strict';
import type { JsonObject } from '../../src/contracts/index.js';
import { createAgentCodex } from '../../src/plugins/agent-codex/service.js';
import { createAgentTrae } from '../../src/plugins/agent-trae/service.js';
import {
  runtimeTools,
  type RuntimeTools,
} from '../../src/runtime/services/agent-execution/runtime-tools.js';
import { object } from '../../src/shared/json.js';
import { agentFixture } from '../fixtures/agent-execution.js';

test('Codex excludes a closed reader when a lost session needs a new thread', async (t) => {
  const tools = ['harness_evidence', 'submit'].map((name) => ({
    name,
    description: name,
    inputSchema: { type: 'object' },
  }));
  const starts: JsonObject[] = [];
  let open = true;
  const reader: RuntimeTools = {
    handles: (name) => name === 'harness_evidence',
    available: (name) => name !== 'harness_evidence' || open,
    async execute() {
      open = false;
      return { stop: true };
    },
  };
  const f = await agentFixture(async (_spec, consume) => {
    const emit = (value: JsonObject) =>
      consume(JSON.stringify(value), (msg) => {
        if (object(msg).id === 2) starts.push(object(msg));
      });
    await emit({ id: 1, result: {} });
    if (starts.length === 2) {
      await emit({
        id: 2,
        error: { code: -32600, message: 'no rollout found for thread id s1' },
      });
      return;
    }
    const threadId = starts.length === 1 ? 's1' : 's2';
    await emit({ id: 2, result: { thread: { id: threadId } } });
    await emit({
      id: 'call',
      method: 'item/tool/call',
      params: {
        threadId,
        tool: open ? 'harness_evidence' : 'submit',
        arguments: {},
      },
    });
    await emit({
      method: 'turn/completed',
      params: { threadId, turn: { status: 'completed' } },
    });
  });
  t.after(f.close);
  const agent = await createAgentCodex(
    { executable: process.execPath },
    f.context,
  );
  await f.execute(
    agent,
    { ...f.request, tools },
    f.context.extend({
      [runtimeTools]: reader,
      agentDelivery: {
        missingDelivery: (calls) =>
          calls.length ? undefined : 'Submit a result.',
      },
    }),
  );
  assert.deepEqual(
    starts.map((start) => start.method),
    ['thread/start', 'thread/resume', 'thread/start'],
  );
  const wire = tools.map((tool) => ({ type: 'function', ...tool }));
  assert.deepEqual(object(starts[0].params).dynamicTools, wire);
  assert.equal(object(starts[1].params).dynamicTools, undefined);
  assert.deepEqual(object(starts[2].params).dynamicTools, wire.slice(1));
});

for (const [name, create] of [
  ['Codex', createAgentCodex],
  ['TRAE CLI', createAgentTrae],
] as const) {
  test(`${name} validates dynamic tools in the main thread and resumes the native session`, async (t) => {
    const tool = {
      name: 'submit',
      description: 'Submit a result.',
      inputSchema: {
        type: 'object',
        properties: { value: { type: 'string' } },
        required: ['value'],
      },
    };
    let launches = 0;
    const f = await agentFixture(async (spec, consume) => {
      launches++;
      const sent: JsonObject[] = [];
      const emit = (value: JsonObject) =>
        consume(JSON.stringify(value), (msg) => sent.push(object(msg)));
      await emit({ id: 1, result: {} });
      assert.doesNotMatch(
        spec.args.join(' '),
        /approval_policy|sandbox|network_access/,
      );
      const start = sent.at(-1)!;
      assert.equal('sandbox' in object(start.params), false);
      assert.equal('approvalPolicy' in object(start.params), false);
      if (launches === 1) {
        assert.equal(start.method, 'thread/start');
        assert.deepEqual(object(start.params).dynamicTools, [
          { type: 'function', ...tool },
        ]);
        assert.equal(object(start.params).ephemeral, false);
      } else {
        assert.equal(start.method, 'thread/resume');
        assert.equal(object(start.params).threadId, 's1');
      }
      await emit({ id: 2, result: { thread: { id: 's1' } } });
      assert.equal('sandboxPolicy' in object(sent.at(-1)!.params), false);
      assert.equal('approvalPolicy' in object(sent.at(-1)!.params), false);
      if (launches === 2) {
        if (name === 'TRAE CLI') {
          await emit({
            method: 'item/completed',
            params: {
              threadId: 's1',
              item: { id: 'm', type: 'agentMessage', text: 'Submitting' },
            },
          });
          await emit({
            method: 'item/started',
            params: {
              threadId: 's1',
              item: { id: 'call', type: 'dynamicToolCall', tool: 'submit' },
            },
          });
        }
        await emit({
          id: 'child-call',
          method: 'item/tool/call',
          params: {
            threadId: 'child',
            tool: 'submit',
            arguments: { value: 'wrong scope' },
          },
        });
        assert.equal(object(sent.at(-1)?.result).success, false);
        for (const value of [2, 'A']) {
          await emit({
            id: 'call',
            method: 'item/tool/call',
            params: { threadId: 's1', tool: 'submit', arguments: { value } },
          });
          const result = object(sent.at(-1)?.result);
          assert.equal(result.success, value === 'A');
          assert.match(
            JSON.stringify(result.contentItems),
            value === 'A' ? /accepted/ : /string/,
          );
        }
      }
      await emit({
        method: 'turn/completed',
        params: { threadId: 's1', turn: { status: 'completed' } },
      });
    });
    t.after(f.close);
    const agent = await create({ executable: process.execPath }, f.context);
    const result = await f.execute(
      agent,
      { ...f.request, tools: [tool] },
      f.context.extend({
        agentDelivery: {
          missingDelivery: (calls) =>
            calls.length ? undefined : 'Submit a result.',
        },
      }),
    );
    assert.equal(launches, 2);
    assert.deepEqual(result, {
      text: '',
      toolCalls: [{ name: 'submit', input: { value: 'A' } }],
    });
  });
}
