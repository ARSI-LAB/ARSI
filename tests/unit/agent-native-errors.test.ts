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
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  agentFixture,
  claudeAgentFixture,
  mockAgentEnvironment,
} from '../fixtures/agent-execution.js';
import { createAgentClaudeCode } from '../../src/plugins/agent-claudecode/service.js';
import { createAgentDsh } from '../../src/plugins/agent-dsh/service.js';
import { createAgentOpenCode } from '../../src/plugins/agent-opencode/service.js';
import { claudeCodeDefinition } from '../../src/plugins/agent-claudecode/index.js';
import { dshDefinition } from '../../src/plugins/agent-dsh/index.js';
import { openCodeDefinition } from '../../src/plugins/agent-opencode/index.js';
import { Registry } from '../../src/runtime/registry/index.js';
import type { JsonObject } from '../../src/contracts/index.js';
import { prepareAgentProject } from '../../src/plugins/shared/agent-editing/project.js';
import { managerFixture } from '../helpers/manager-fixture.js';
import { readAgentRecords } from '../../src/runtime/storage/agent-records.js';
import { string } from '../../src/shared/json.js';
import { AgentOutputError } from '../../src/contracts/runtime/errors.js';

for (const [name, create, events] of [
  [
    'Claude Code',
    createAgentClaudeCode,
    [
      {
        type: 'result',
        is_error: false,
        subtype: 'success',
        result: [],
      },
    ],
  ],
  [
    'DSH',
    createAgentDsh,
    [
      { type: 'session', sessionId: 's' },
      { type: 'final', sessionId: 's', reason: { kind: 'completed' } },
    ],
  ],
  [
    'OpenCode',
    createAgentOpenCode,
    [{ type: 'step_finish', part: { messageID: 'm', reason: 'length' } }],
  ],
] as const) {
  test(`${name} reports an unusable terminal reply`, async (t) => {
    let launches = 0;
    const fixture = name === 'Claude Code' ? claudeAgentFixture : agentFixture;
    const f = await fixture(async (_spec, consume) => {
      launches++;
      for (const event of events)
        await consume(JSON.stringify(event), () => {});
    });
    t.after(f.close);
    const agent = await create({ executable: process.execPath }, f.context);
    await assert.rejects(f.execute(agent), AgentOutputError);
    assert.equal(launches, 1);
    if (name === 'Claude Code') {
      const records = await readAgentRecords(f.context.directory, 0, 100, true);
      assert.equal(records.recording, 'closed');
      assert.deepEqual(records.items.at(-1)?.event, {
        type: 'run.finished',
        status: 'completed',
        nativeStatus: 'success',
      });
    }
  });
}

for (const [name, create, events, pattern] of [
  [
    'Claude Code',
    createAgentClaudeCode,
    [{ type: 'result', is_error: true, subtype: 'error_during_execution' }],
    /task failed/,
  ],
  [
    'Claude Code',
    createAgentClaudeCode,
    [
      {
        type: 'result',
        is_error: false,
        subtype: 'success',
        permission_denials: [{}],
      },
    ],
    /requires permission/,
  ],
  ['DSH', createAgentDsh, [], /no final result/],
  [
    'DSH',
    createAgentDsh,
    [
      { type: 'session', sessionId: 's' },
      {
        type: 'final',
        sessionId: 's',
        reason: { kind: 'aborted' },
        text: '{"answer":"ok"}',
      },
    ],
    /did not complete/,
  ],
  [
    'DSH',
    createAgentDsh,
    [
      { type: 'session', sessionId: 's' },
      {
        type: 'final',
        sessionId: 'other',
        reason: { kind: 'completed' },
        text: '{"answer":"ok"}',
      },
    ],
    /Invalid DSH final session/,
  ],
  [
    'DSH',
    createAgentDsh,
    [{ type: 'error', message: 'native error' }],
    /native error/,
  ],
  [
    'OpenCode',
    createAgentOpenCode,
    [{ type: 'text', part: { messageID: 'm', text: '{"answer":"ok"}' } }],
    /no successfully completed/,
  ],
  [
    'OpenCode',
    createAgentOpenCode,
    [{ type: 'step_finish', part: { messageID: 'm', reason: 'error' } }],
    /no successfully completed/,
  ],
  ['OpenCode', createAgentOpenCode, [{ type: 'error' }], /execution failed/],
] as const) {
  test(`${name} rejects native failure without another launch: ${pattern.source}`, async (t) => {
    let launches = 0;
    const fixture = name === 'Claude Code' ? claudeAgentFixture : agentFixture;
    const f = await fixture(async (_spec, consume) => {
      launches++;
      for (const event of events)
        await consume(JSON.stringify(event), () => {});
    });
    t.after(() => f.close());
    const agent = await create({ executable: process.execPath }, f.context);
    await assert.rejects(f.execute(agent), pattern);
    assert.equal(launches, 1);
    if (name === 'DSH')
      await assert.rejects(
        access(join(f.context.directory, 'dsh-launch.json')),
        {
          code: 'ENOENT',
        },
      );
  });
}

for (const [name, definition] of [
  ['Claude Code', claudeCodeDefinition],
  ['DSH', dshDefinition],
  ['OpenCode', openCodeDefinition],
] as const) {
  test(`${name} preserves launch failures and rejects invalid configuration`, async (t) => {
    const registry = new Registry();
    t.after(() => registry.dispose());
    registry.registerOperation(definition);
    const fixture = name === 'Claude Code' ? claudeAgentFixture : agentFixture;
    const f = await fixture(async () => {
      throw new Error('Native launch failed');
    });
    t.after(() => f.close());
    const invalidConfigs: JsonObject[] = [
      { executable: '' },
      { unsupported: true },
    ];
    for (const invalid of invalidConfigs)
      await assert.rejects(
        registry.get(definition.id).create(invalid, f.context),
        /config/,
      );
    const agent = await definition.create(
      { executable: process.execPath },
      f.context,
    );
    await assert.rejects(f.execute(agent), /Native launch failed/);
  });
}

for (const { definition, flag, failure, expected } of [
  {
    definition: openCodeDefinition,
    flag: '--model=',
    failure: 'process.stderr.write(message); process.exitCode = 17;',
    expected: /Agent process exited with 17: native value \[REDACTED\]/,
  },
  {
    definition: dshDefinition,
    flag: '--session-id=',
    failure: 'console.log(JSON.stringify({ type: "error", message }));',
    expected: /DSH execution failed: native value \[REDACTED\]/,
  },
]) {
  test(`${definition.id} removes expanded option values from saved failure diagnostics`, async (t) => {
    const value = 'rsi-option-diagnostic-fixture';
    mockAgentEnvironment(t, {
      RSI_TEST_NATIVE_VALUE: value,
      OPENCODE_CONFIG: undefined,
      OPENCODE_CONFIG_CONTENT: undefined,
      OPENCODE_DISABLE_PROJECT_CONFIG: 'true',
    });
    const directory = await mkdtemp(join(tmpdir(), 'rsi-native-diagnostic-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const executable = join(directory, 'native-agent.mjs');
    await writeFile(
      executable,
      `const flag = ${JSON.stringify(flag)};
const arg = process.argv.find((arg) => arg.startsWith(flag));
if (arg?.slice(flag.length) !== process.env.RSI_TEST_NATIVE_VALUE)
  throw new Error('Native process did not receive the expanded option');
const message = 'native value ' + arg.slice(flag.length);
${failure}
`,
    );

    const fixture = await managerFixture(
      async (context) =>
        context.invokeAgent('agent', {
          cwd: await prepareAgentProject(
            context,
            'diagnostic test',
            {},
            [],
            [],
          ),
          message: 'Return an object.',
        }),
      {
        plugins: [definition],
        bindings: {
          agent: {
            plugin: definition.id,
            config: {
              executable,
              options: [flag + '${RSI_TEST_NATIVE_VALUE}'],
            },
          },
        },
      },
    );
    t.after(() => fixture.dispose());
    await assert.rejects(fixture.run(), /native value/);
    const receipt = (await fixture.manager.facts.list('calls')).find(
      (call) => call.bindingId === 'agent',
    );
    assert(receipt);
    assert.equal(receipt.status, 'failed');
    assert.match(string(receipt.error), expected);
    assert.ok(!JSON.stringify(receipt).includes(value));

    if (definition === dshDefinition) {
      const records = await readAgentRecords(
        join(
          fixture.manager.directory,
          'experiments',
          'test',
          'traces',
          string(receipt.callId),
        ),
        0,
        100,
        true,
      );
      const finished = records.items.find(
        (item) => item.event.type === 'run.finished',
      );
      assert.equal(finished?.event.type, 'run.finished');
      assert.equal(finished.event.error, 'native value [REDACTED]');
    }
  });
}
