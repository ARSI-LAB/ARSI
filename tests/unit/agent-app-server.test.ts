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
import { join } from 'node:path';
import type { JsonObject } from '../../src/contracts/index.js';
import { createAgentCodex } from '../../src/plugins/agent-codex/service.js';
import { createAgentTrae } from '../../src/plugins/agent-trae/service.js';
import { object, string } from '../../src/shared/json.js';
import { runtimeTools } from '../../src/runtime/services/agent-execution/runtime-tools.js';
import { fixtureMemory } from '../helpers/memory-tools.js';
import {
  agentFixture,
  mockAgentEnvironment,
} from '../fixtures/agent-execution.js';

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
      const codex = name === 'Codex';
      assert.equal(
        spec.env?.CODEX_HOME,
        codex ? join(f.root, '.arsi', 'codex') : desktop,
      );
      assert.equal(
        spec.env?.CODEX_SQLITE_HOME,
        codex ? join(f.root, '.arsi', 'codex') : sqlite,
      );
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
          { type: 'function', ...index },
        ]);
        assert.equal(object(start.params).ephemeral, false);
      } else {
        assert.equal(start.method, 'thread/resume');
        assert.equal(object(start.params).threadId, 's1');
      }
      await emit({ id: 2, result: { thread: { id: 's1' } } });
      const input = object(sent.at(-1)!.params).input;
      assert.ok(Array.isArray(input));
      const prompt = string(object(input[0]).text);
      if (launches === 1) {
        assert.match(prompt, /`global_index`/);
        assert.doesNotMatch(
          prompt,
          /session_index|session_query|global_query|write_session_note/,
        );
      } else {
        assert.match(prompt, /Delivery supplement/);
        assert.doesNotMatch(prompt, /global_index|Memory tools/);
      }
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
    const desktop = join(f.root, 'desktop');
    const sqlite = join(f.root, 'desktop-db');
    mockAgentEnvironment(t, {
      HOME: f.root,
      USERPROFILE: f.root,
      CODEX_HOME: desktop,
      CODEX_SQLITE_HOME: sqlite,
      ARSI_CODEX_HOME: undefined,
    });
    const agent = await create({ executable: process.execPath }, f.context);
    const memory = await fixtureMemory(f.context);
    const index = memory.tools.find((item) => item.name === 'global_index')!;
    const result = await f.execute(
      agent,
      { ...f.request, tools: [tool, index] },
      f.context.extend({
        [runtimeTools]: memory,
        agentDelivery: {
          missingDelivery: (calls) =>
            calls.length ? undefined : 'Submit a result.',
        },
      }),
    );
    assert.equal(launches, 2);
    assert.equal(process.env.CODEX_HOME, desktop);
    assert.equal(process.env.CODEX_SQLITE_HOME, sqlite);
    assert.deepEqual(result, {
      text: '',
      toolCalls: [{ name: 'submit', input: { value: 'A' } }],
    });
  });
}
