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
import { agentContract } from '../../src/contracts/index.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { createAgentCodex } from '../../src/plugins/agent-codex/service.js';
import { createAgentTrae } from '../../src/plugins/agent-trae/service.js';
import { createAgentClaudeCode } from '../../src/plugins/agent-claudecode/service.js';
import { createAgentDsh } from '../../src/plugins/agent-dsh/service.js';
import { createAgentOpenCode } from '../../src/plugins/agent-opencode/service.js';
import {
  agentFixture,
  claudeAgentFixture,
  mockAgentEnvironment,
} from '../fixtures/agent-execution.js';

test('a standalone Registry Agent deadline releases pending tool validation', async (t) => {
  const fixture = await agentFixture();
  t.after(fixture.close);
  const registry = new Registry();
  t.after(() => registry.dispose());
  let backendSignal: AbortSignal | undefined;
  registry.registerOperation({
    id: 'test.timed-validation',
    contract: agentContract,
    configSchema: {
      type: 'object',
      'x-rsi-agent-timeout': 'deadlineMs',
      properties: { deadlineMs: { type: 'integer' } },
    },
    async create() {
      return {
        async execute(_request, context) {
          backendSignal = context.signal;
          await context.callAgentTool('check', {});
          return { text: 'Accepted.' };
        },
        async dispose() {},
      };
    },
  });
  const scope = fixture.context.extend({
    agentDelivery: {
      validateTool(_name, _input, _accepted, signal) {
        t.mock.timers.tick(100);
        if (!signal.aborted)
          throw new Error('Validation missed the configured deadline');
        return new Promise<void>(() => {});
      },
    },
  });
  const operation = await registry
    .get('test.timed-validation')
    .create({ deadlineMs: 100 }, scope);
  t.after(() => operation.dispose());
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await assert.rejects(
    operation.execute(
      {
        ...fixture.request,
        tools: [
          {
            name: 'check',
            description: 'Check.',
            inputSchema: { type: 'object' },
          },
        ],
      },
      scope,
    ),
    /Agent execution timed out/,
  );
  assert.equal(backendSignal?.aborted, true);
  assert.equal(scope.signal.aborted, false);
  assert.equal(
    (await scope.facts.read('agent-delivery', scope.callId)).phase,
    'settled',
  );
});

for (const [name, create] of [
  ['Codex', createAgentCodex],
  ['TRAE', createAgentTrae],
  ['Claude Code', createAgentClaudeCode],
  ['DSH', createAgentDsh],
  ['OpenCode', createAgentOpenCode],
] as const) {
  test(`${name} retains config.timeoutMs and cancels its process scope`, async (t) => {
    const fixture = name === 'Claude Code' ? claudeAgentFixture : agentFixture;
    const f = await fixture(async (_spec, _consume, context) => {
      context.signal.throwIfAborted();
      await new Promise<void>((resolve) =>
        context.signal.addEventListener('abort', () => resolve(), {
          once: true,
        }),
      );
      context.signal.throwIfAborted();
    });
    t.after(() => f.close());
    if (name === 'Codex') mockAgentEnvironment(t, { ARSI_CODEX_HOME: f.root });
    const operation = await create(
      { executable: process.execPath, timeoutMs: 50 },
      f.context,
    );
    await assert.rejects(f.execute(operation), /Agent execution timed out/);
    assert.equal(f.context.signal.aborted, false);
  });
}
