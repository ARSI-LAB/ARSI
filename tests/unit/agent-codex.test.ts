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

import type { JsonValue, JsonObject } from '../../src/contracts/index.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentCodex } from '../../src/plugins/agent-codex/service.js';
import {
  agentFixture,
  mockAgentEnvironment,
} from '../fixtures/agent-execution.js';
import { object } from '../../src/shared/json.js';
import { readAgentRecords } from '../../src/runtime/storage/agent-records.js';

for (const mode of [
  'default',
  'explicit-read-only',
  'effective-read-only',
] as const) {
  test(`Codex file delivery checks the sandbox before submitting a turn: ${mode}`, async (t) => {
    const sent: JsonObject[] = [];
    const f = await agentFixture(async (_spec, consume) => {
      const emit = (message: JsonObject) =>
        consume(JSON.stringify(message), (value) => sent.push(object(value)));
      await emit({ id: 1, result: {} });
      const read = sent.at(-1)!;
      assert.equal(read.method, 'config/read');
      await emit({
        id: read.id!,
        result: {
          config: {
            sandbox_mode: mode === 'explicit-read-only' ? 'read-only' : null,
          },
        },
      });
      const start = sent.at(-1)!;
      assert.equal(start.method, 'thread/start');
      assert.equal(object(start.params).sandbox, 'workspace-write');
      assert.equal(object(start.params).approvalPolicy, 'never');
      await emit({
        id: start.id!,
        result: {
          thread: { id: 't' },
          approvalPolicy: 'never',
          sandbox: {
            type:
              mode === 'effective-read-only' ? 'readOnly' : 'workspaceWrite',
          },
        },
      });
      await emit({
        method: 'item/completed',
        params: { threadId: 't', item: { type: 'agentMessage', text: 'done' } },
      });
      await emit({
        method: 'turn/completed',
        params: { threadId: 't', turn: { status: 'completed' } },
      });
    });
    t.after(() => f.close());
    mockAgentEnvironment(t, { ARSI_CODEX_HOME: f.root });
    const agent = await createAgentCodex(
      { executable: process.execPath },
      f.context,
    );
    const execution = f.execute(agent, {
      ...f.request,
      capture: ['candidate'],
    });
    if (mode === 'default') {
      assert.equal((await execution).text, 'done');
      assert.equal(sent.at(-1)?.method, 'turn/start');
    } else {
      await assert.rejects(execution, /writable workspace/);
      assert(!sent.some((m) => m.method === 'turn/start'));
    }
  });
}

test('Codex records commentary and tool calls and returns the main thread’s final text', async (t) => {
  const sent: JsonValue[] = [];
  const f = await agentFixture(async (spec, consume) => {
    assert(spec.interactive);
    const send = (message: JsonValue) => sent.push(message);
    for (const message of [
      { id: 1, result: {} },
      { id: 2, result: { thread: { id: 'thread1' }, model: 'test' } },
      {
        method: 'item/completed',
        params: {
          threadId: 'thread1',
          item: {
            id: 'comment',
            type: 'agentMessage',
            phase: 'commentary',
            text: 'Reading',
          },
        },
      },
      {
        method: 'item/started',
        params: {
          threadId: 'thread1',
          item: {
            id: 'tool1',
            type: 'commandExecution',
            command: 'cat candidate/input.txt',
          },
        },
      },
      {
        method: 'item/completed',
        params: {
          threadId: 'thread1',
          item: {
            id: 'tool1',
            type: 'commandExecution',
            status: 'completed',
            aggregatedOutput: 'original',
          },
        },
      },
      {
        method: 'item/completed',
        params: {
          threadId: 'thread1',
          item: { id: 'answer', type: 'agentMessage', text: '{"answer":"ok"}' },
        },
      },
      {
        method: 'item/completed',
        params: {
          threadId: 'child',
          turnId: 'child-turn',
          item: {
            id: 'child-message',
            type: 'agentMessage',
            text: 'Child output',
          },
        },
      },
      {
        method: 'item/completed',
        params: {
          threadId: 'thread1',
          item: {
            id: 'delegate',
            type: 'collabToolCall',
            tool: 'spawnAgent',
            senderThreadId: 'thread1',
            receiverThreadIds: ['child'],
            status: 'completed',
          },
        },
      },
      {
        method: 'turn/completed',
        params: {
          threadId: 'child',
          turn: { id: 'child-turn', status: 'completed' },
        },
      },
      ...['item/started', 'item/completed'].map((method) => ({
        method,
        params: {
          threadId: 'thread1',
          item: {
            id: 'lifecycle',
            type: 'subAgentActivity',
            kind: 'started',
            agentThreadId: 'child',
            agentPath: '/root/baseline',
          },
        },
      })),
      ...['item/started', 'item/completed'].map((method) => ({
        method,
        params: {
          threadId: 'thread1',
          item: {
            id: 'wait-1',
            type: 'collabAgentToolCall',
            tool: 'wait',
            senderThreadId: 'thread1',
            receiverThreadIds: [],
            startedAtMs: 1000,
            ...(method === 'item/completed'
              ? { completedAtMs: 1300, status: 'completed' }
              : { status: 'inProgress' }),
          },
        },
      })),
      {
        method: 'thread/started',
        params: {
          thread: {
            id: 'declared-child',
            parentThreadId: 'thread1',
            agentRole: 'reviewer',
          },
        },
      },
      {
        method: 'turn/completed',
        params: {
          threadId: 'thread1',
          turn: { id: 'main-turn', status: 'completed' },
        },
      },
    ])
      await consume(JSON.stringify(message), send);
  });
  t.after(() => f.close());
  mockAgentEnvironment(t, { ARSI_CODEX_HOME: f.root });
  const agent = await createAgentCodex(
    { executable: process.execPath },
    f.context,
  );
  assert.deepEqual(await f.execute(agent), { text: '{"answer":"ok"}' });
  assert.equal(sent.length, 3);
  const records = await readAgentRecords(f.context.directory, 0, 100, true);
  const submitted = object(object(sent.at(-1)).params);
  assert.deepEqual(submitted.input, [
    { type: 'text', text: f.request.message },
  ]);
  assert(!Object.hasOwn(submitted, 'outputSchema'));
  assert.deepEqual(records.submitted?.event, {
    type: 'task.submitted',
    text: Array.isArray(submitted.input)
      ? object(submitted.input[0]).text
      : undefined,
  });
  assert.equal(records.gaps, 0);
  assert.deepEqual(
    records.items
      .filter((r) => r.type === 'subagent.activity')
      .map((r) => [r.runId, r.event]),
    [
      [
        'main',
        {
          type: 'subagent.activity',
          activity: 'started',
          childRunId: 'child',
          agentPath: '/root/baseline',
        },
      ],
    ],
  );
  const waits = records.items.filter(
    (r) =>
      (r.event.type === 'tool.started' || r.event.type === 'tool.completed') &&
      r.event.toolCallId === 'wait-1',
  );
  assert.deepEqual(
    waits.map((r) => [r.runId, r.type]),
    [
      ['main', 'tool.started'],
      ['main', 'tool.completed'],
    ],
  );
  assert.equal(
    waits[1].event.type === 'tool.completed' && waits[1].event.durationMs,
    300,
  );
  const finishes = records.items.filter((r) => r.type === 'run.finished');
  assert.deepEqual(
    finishes.map(({ runId, native, event }) => [runId, native?.turnId, event]),
    [
      [
        'child',
        'child-turn',
        {
          type: 'run.finished',
          status: 'completed',
          nativeStatus: 'completed',
        },
      ],
      [
        'main',
        'main-turn',
        {
          type: 'run.finished',
          status: 'completed',
          nativeStatus: 'completed',
        },
      ],
    ],
  );
  assert.deepEqual(
    records.items.find((r) => r.runId === 'child' && r.type === 'run.linked')
      ?.event,
    { type: 'run.linked', parentRunId: 'main' },
  );
  assert.deepEqual(
    records.items.find(
      (r) => r.runId === 'declared-child' && r.type === 'run.started',
    )?.event,
    {
      type: 'run.started',
      backend: 'agent.codex',
      parentRunId: 'main',
      role: 'reviewer',
    },
  );
  assert(
    records.items.some(
      (r) =>
        r.event?.type === 'message.completed' && r.event.phase === 'commentary',
    ),
  );
  assert(records.items.some((r) => r.event?.type === 'tool.completed'));
});

test('Codex preserves whitespace and empty replies from the main turn', async (t) => {
  const answers = ['  Changed the filename.\r\nChecks passed.  ', ''];
  let launches = 0;
  const f = await agentFixture(async (spec, consume) => {
    assert(spec.interactive);
    const text = answers[launches++];
    const sent: JsonValue[] = [];
    const send = (message: JsonValue) => sent.push(message);
    for (const reply of [
      { id: 1, result: {} },
      { id: 2, result: { thread: { id: 'main' } } },
      {
        method: 'item/completed',
        params: {
          threadId: 'main',
          item: { type: 'agentMessage', phase: 'commentary', text: 'Working' },
        },
      },
      ...(text
        ? [
            {
              method: 'item/completed',
              params: {
                threadId: 'main',
                item: { type: 'agentMessage', phase: 'final_answer', text },
              },
            },
          ]
        : []),
      {
        method: 'item/completed',
        params: {
          threadId: 'child',
          item: { type: 'agentMessage', phase: 'final_answer', text: 'Child' },
        },
      },
      {
        method: 'turn/completed',
        params: { threadId: 'main', turn: { status: 'completed' } },
      },
    ])
      await consume(JSON.stringify(reply), send);
    const turn = object(sent.at(-1));
    assert.equal(turn.method, 'turn/start');
    assert(!Object.hasOwn(object(turn.params), 'outputSchema'));
  });
  t.after(() => f.close());
  mockAgentEnvironment(t, { ARSI_CODEX_HOME: f.root });
  const agent = await createAgentCodex(
    { executable: process.execPath },
    f.context,
  );
  const { cwd, message } = f.request;
  for (const text of answers)
    assert.deepEqual(
      await f.execute(
        agent,
        { cwd, message },
        f.context.extend({ callId: 'answer-' + launches }),
      ),
      { text },
    );
  const records = await readAgentRecords(f.context.directory, 0, 100, true);
  assert.deepEqual(records.submitted?.event, {
    type: 'task.submitted',
    text: message,
  });
});

for (const model of [undefined, 'explicit model']) {
  test(`Codex forwards CLI options and sends a text turn with model ${model ?? 'default'}`, async (t) => {
    let directory = '';
    const sent: Array<JsonObject> = [];
    const f = await agentFixture(async (spec, consume, scope) => {
      directory = scope.agentProject!;
      const send = (message: JsonValue) => {
        sent.push(JSON.parse(JSON.stringify(message)));
      };
      assert.doesNotMatch(
        spec.args.join(' '),
        /approval_policy|sandbox|network_access/,
      );
      assert.deepEqual(
        spec.args.slice(-(model ? 4 : 1)),
        model
          ? [
              'app-server',
              `--config=model="${model}"`,
              '-c',
              'model_reasoning_effort="high"',
            ]
          : ['app-server'],
      );
      await consume(JSON.stringify({ id: 1, result: {} }), send);
      await consume(
        JSON.stringify({ id: 2, result: { thread: { id: 't' } } }),
        send,
      );
      await consume(
        JSON.stringify({
          method: 'item/completed',
          params: {
            threadId: 't',
            item: { type: 'agentMessage', text: '{"answer":"ok"}' },
          },
        }),
        send,
      );
      await consume(
        JSON.stringify({
          method: 'turn/completed',
          params: { threadId: 't', turn: { status: 'completed' } },
        }),
        send,
      );
    });
    t.after(() => f.close());
    mockAgentEnvironment(t, { ARSI_CODEX_HOME: f.root });
    const agent = await createAgentCodex(
      {
        executable: process.execPath,
        ...(model
          ? {
              options: [
                '--config=model="${RSI_TEST_CODEX_MODEL}"',
                '-c',
                'model_reasoning_effort="high"',
              ],
            }
          : {}),
      },
      f.context,
    );
    if (model) mockAgentEnvironment(t, { RSI_TEST_CODEX_MODEL: model });
    assert.deepEqual(await f.execute(agent), { text: '{"answer":"ok"}' });
    assert.deepEqual(
      sent.find((message) => message.method === 'thread/start'),
      {
        id: 2,
        method: 'thread/start',
        params: {
          cwd: directory,
          ephemeral: true,
        },
      },
    );
    const turn = sent.find((message) => message.method === 'turn/start')!
      .params as JsonObject;
    assert(!Object.hasOwn(turn, 'outputSchema'));
    assert.equal('baseInstructions' in turn, false);
    assert.equal('approvalPolicy' in turn, false);
  });
}

for (const [message, pattern] of [
  [
    { id: 1, error: { code: -32000, message: 'Native transport failed' } },
    /Native transport failed.*-32000/,
  ],
  [
    { id: 9, method: 'item/commandExecution/requestApproval', params: {} },
    /requires interactive input or approval/,
  ],
  [
    {
      method: 'turn/completed',
      params: {
        turn: {
          status: 'failed',
          error: { code: 'context_window_exceeded', message: 'Context full' },
        },
      },
    },
    /Context full.*context_window_exceeded/,
  ],
] as const) {
  test(`Codex preserves native failure: ${pattern.source}`, async (t) => {
    let launches = 0;
    const f = await agentFixture(async (_spec, consume) => {
      launches++;
      if ('method' in message)
        await consume(
          JSON.stringify({ id: 2, result: { thread: { id: 't' } } }),
          () => {},
        );
      await consume(JSON.stringify(message), () => {});
    });
    t.after(() => f.close());
    mockAgentEnvironment(t, { ARSI_CODEX_HOME: f.root });
    const agent = await createAgentCodex(
      { executable: process.execPath },
      f.context,
    );
    await assert.rejects(f.execute(agent), pattern);
    assert.equal(launches, 'method' in message ? 1 : 3);
  });
}

for (const sandbox of ['elevated', 'unelevated'] as const) {
  test(
    `Codex retains the native Windows ${sandbox} sandbox in standalone execution`,
    { skip: process.platform !== 'win32' },
    async (t) => {
      const sent: Array<JsonObject> = [];
      const f = await agentFixture(async (spec, consume) => {
        assert.deepEqual(spec.args.slice(-5), [
          'app-server',
          '-c',
          `windows.sandbox="${sandbox}"`,
          '-c',
          'sandbox_mode="read-only"',
        ]);
        assert.equal(
          spec.args.filter((arg) => arg.includes('sandbox')).length,
          2,
        );
        assert.doesNotMatch(
          spec.args.join(' '),
          /network_access|approval_policy/,
        );
        assert.equal(
          Object.keys(spec.env ?? {}).some(
            (name) => name.toUpperCase() === 'CODEX_WINDOWS_REGISTERED_CORE',
          ),
          false,
        );
        const send = (message: JsonValue) =>
          sent.push(JSON.parse(JSON.stringify(message)));
        for (const message of [
          { id: 1, result: {} },
          { id: 2, result: { thread: { id: 't' } } },
          {
            method: 'item/completed',
            params: {
              threadId: 't',
              item: { type: 'agentMessage', text: '{"answer":"ok"}' },
            },
          },
          {
            method: 'turn/completed',
            params: { threadId: 't', turn: { status: 'completed' } },
          },
        ])
          await consume(JSON.stringify(message), send);
      });
      t.after(() => f.close());
      mockAgentEnvironment(t, { ARSI_CODEX_HOME: f.root });
      const previous = process.env.CODEX_WINDOWS_REGISTERED_CORE;
      process.env.CODEX_WINDOWS_REGISTERED_CORE = '1';
      t.after(() => {
        if (previous === undefined)
          delete process.env.CODEX_WINDOWS_REGISTERED_CORE;
        else process.env.CODEX_WINDOWS_REGISTERED_CORE = previous;
      });
      const agent = await createAgentCodex(
        {
          executable: process.execPath,
          options: [
            '-c',
            `windows.sandbox="${sandbox}"`,
            '-c',
            'sandbox_mode="read-only"',
          ],
        },
        f.context,
      );
      assert.deepEqual(await f.execute(agent), { text: '{"answer":"ok"}' });
      assert.equal(
        sent.some((message) => message.method === 'config/read'),
        false,
      );
      const start = object(
        sent.find((message) => message.method === 'thread/start')!.params,
      );
      assert.equal('sandbox' in start, false);
      assert.equal('approvalPolicy' in start, false);
      assert.equal(process.env.CODEX_WINDOWS_REGISTERED_CORE, '1');
    },
  );
}

for (const phase of ['startup', 'submitted'] as const) {
  test(`Codex retries only before turn submission: ${phase}`, async (t) => {
    let launches = 0;
    let turns = 0;
    const f = await agentFixture(async (_spec, consume) => {
      launches++;
      if (phase === 'startup' && launches === 1)
        throw new Error('startup failed');
      await consume(
        JSON.stringify({ id: 2, result: { thread: { id: 't' } } }),
        () => {
          turns++;
        },
      );
      if (phase === 'submitted') throw new Error('turn interrupted');
      await consume(
        JSON.stringify({
          method: 'item/completed',
          params: {
            threadId: 't',
            item: { id: 'm', type: 'agentMessage', text: '{"answer":"ok"}' },
          },
        }),
        () => {},
      );
      await consume(
        JSON.stringify({
          method: 'turn/completed',
          params: { threadId: 't', turn: { status: 'completed' } },
        }),
        () => {},
      );
    });
    t.after(() => f.close());
    mockAgentEnvironment(t, { ARSI_CODEX_HOME: f.root });
    const agent = await createAgentCodex(
      { executable: process.execPath },
      f.context,
    );
    if (phase === 'submitted')
      await assert.rejects(f.execute(agent), /turn interrupted/);
    else assert.deepEqual(await f.execute(agent), { text: '{"answer":"ok"}' });
    assert.equal(launches, phase === 'startup' ? 2 : 1);
    assert.equal(turns, 1);
  });
}

test('Codex preserves an unconfirmed process cleanup when cancellation happens during startup', async (t) => {
  const f = await agentFixture();
  t.after(f.close);
  mockAgentEnvironment(t, { ARSI_CODEX_HOME: f.root });
  const controller = new AbortController();
  const unknown = Object.assign(new Error('Process group still live'), {
    status: 'unknown',
  });
  const { runSession } = await import(
    '../../src/plugins/shared/app-server/session.js'
  );
  await assert.rejects(
    runSession({
      backend: 'agent.codex',
      command: { executable: process.execPath, args: [] },
      directory: f.directory,
      options: [],
      request: f.request,
      context: f.context,
      signal: controller.signal,
      record: () => {},
      redact: (value) => value,
      async launch() {
        controller.abort(new Error('Cancelled'));
        throw unknown;
      },
    }),
    (e) => e === unknown,
  );
});

test('Codex fails permanent startup errors without relaunching', async (t) => {
  mockAgentEnvironment(t, { ARSI_CODEX_HOME: 'inherit' });
  for (const failure of ['missing executable', -32600, -32601, -32602]) {
    let launches = 0;
    const f = await agentFixture(async (_spec, consume) => {
      launches++;
      await consume(
        JSON.stringify({
          id: 2,
          error: { code: failure, message: 'Permanent startup rejection' },
        }),
        () => {},
      );
    });
    t.after(f.close);
    const agent = await createAgentCodex(
      {
        executable:
          typeof failure === 'string'
            ? f.root + '/uninstalled-codex'
            : process.execPath,
      },
      f.context,
    );
    await assert.rejects(
      f.execute(agent),
      typeof failure === 'string' ? /ENOENT/ : /Permanent startup rejection/,
    );
    const records = await readAgentRecords(f.context.directory, 0, 100, true);
    assert.equal(
      records.items.filter((x) => x.event?.type === 'startup.retrying').length,
      0,
    );
    assert.equal(launches, typeof failure === 'string' ? 0 : 1);
  }
});
