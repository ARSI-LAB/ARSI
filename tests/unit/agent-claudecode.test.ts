import test from 'node:test';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { AgentOutputError } from '../../src/contracts/runtime/errors.js';
import { createAgentClaudeCode } from '../../src/plugins/agent-claudecode/service.js';
import {
  agentFixture,
  claudeAgentFixture,
  mockAgentEnvironment,
} from '../fixtures/agent-execution.js';
import { readAgentRecords } from '../../src/runtime/storage/agent-records.js';

const executable = process.execPath;

function claudeUserFrame(message: string): unknown {
  return {
    type: 'user',
    message: { role: 'user', content: message },
    parent_tool_use_id: null,
    session_id: 'default',
    client_composed: true,
  };
}

test('Claude records thinking and correlated tool results and returns the final text', async (t) => {
  mockAgentEnvironment(t, { RSI_TEST_CLAUDE_PROMPT: 'Check each file.' });
  const f = await claudeAgentFixture(async (spec, consume) => {
    const inputOption = spec.args.indexOf('--input-format');
    assert.notEqual(inputOption, -1);
    assert.equal(spec.args[inputOption + 1], 'stream-json');
    assert.deepEqual(spec.input.split('\n').slice(1), ['']);
    assert.deepEqual(
      JSON.parse(spec.input),
      claudeUserFrame(f.request.message),
    );
    assert(!spec.args.includes('--json-schema'));
    assert(spec.args.includes('stream-json'));
    assert(spec.args.includes('--forward-subagent-text'));
    assert.deepEqual(spec.args.slice(-6), [
      '--model',
      'sonnet',
      '--effort',
      'low',
      '--append-system-prompt',
      'Check each file.',
    ]);
    for (const message of [
      { type: 'assistant', message: null },
      {
        type: 'assistant',
        message: {
          id: 'm1',
          content: [
            { type: 'thinking', thinking: 'visible' },
            { type: 'text', text: 'Working' },
            {
              type: 'tool_use',
              id: 't1',
              name: 'Read',
              input: { path: 'candidate/input.txt' },
            },
          ],
        },
      },
      {
        type: 'user',
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 't1', content: 'original' },
          ],
        },
      },
      {
        type: 'assistant',
        message: {
          id: 'delegate',
          content: [
            {
              type: 'tool_use',
              id: 'delegate-child',
              name: 'Agent',
              input: { prompt: 'Inspect the evidence' },
            },
          ],
        },
      },
      {
        type: 'assistant',
        parent_tool_use_id: 'delegate-child',
        message: {
          id: 'child-answer',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Observed evidence' }],
        },
      },
      {
        type: 'assistant',
        message: {
          id: 'main-answer',
          content: [{ type: 'text', text: 'Task completed.' }],
        },
      },
      {
        type: 'result',
        is_error: false,
        subtype: 'success',
        result: 'Task completed.',
        usage: { input_tokens: 10 },
      },
    ])
      await consume(JSON.stringify(message), () => {});
  });
  t.after(() => f.close());
  const agent = await createAgentClaudeCode(
    {
      executable,
      options: [
        '--model',
        'sonnet',
        '--effort',
        'low',
        '--append-system-prompt',
        '${RSI_TEST_CLAUDE_PROMPT}',
      ],
    },
    f.context,
  );
  assert.deepEqual(await f.execute(agent), { text: 'Task completed.' });
  const records = await readAgentRecords(f.context.directory, 0, 100, true);
  assert.deepEqual(records.submitted?.event, {
    type: 'task.submitted',
    text: f.request.message,
  });
  assert.deepEqual(records.items.at(-1)?.event, {
    type: 'run.finished',
    status: 'completed',
    nativeStatus: 'success',
  });
  assert(
    records.items.some(
      (item) =>
        item.event?.type === 'observation.gap' &&
        item.event.reason.includes('object'),
    ),
  );
  assert(
    records.items.some(
      (r) => r.event?.type === 'tool.completed' && r.event.toolCallId === 't1',
    ),
  );
  assert(
    records.items.some(
      (r) =>
        r.event?.type === 'message.completed' && r.event.thinking === 'visible',
    ),
  );
  const delegation = records.items.find(
    ({ event }) => event.type === 'subagent.activity',
  );
  assert.equal(delegation?.runId, 'main');
  assert.deepEqual(delegation.event, {
    type: 'subagent.activity',
    activity: 'started',
    childRunId: 'delegate-child',
    text: 'Inspect the evidence',
  });
  const child = await readAgentRecords(
    f.context.directory,
    0,
    1,
    true,
    'delegate-child',
  );
  assert.equal(child.delegation?.message, 'Inspect the evidence');
  const finals = records.finalResponses.map(
    ({ sequence }) =>
      records.items.find((item) => item.sequence === sequence)?.event,
  );
  assert.deepEqual(
    finals.map((event) =>
      event?.type === 'message.completed' ? event.text : null,
    ),
    ['Observed evidence', 'Task completed.'],
  );
  assert.equal(finals[1]?.type, 'message.completed');
  assert.match(finals[1].messageId, /^main-answer:/);
});

test('Claude preserves whitespace and empty terminal replies', async (t) => {
  const answers = ['  Updated the workspace.\r\nDone.  ', ''];
  let launches = 0;
  const f = await claudeAgentFixture(async (spec, consume) => {
    assert(!spec.args.includes('--json-schema'));
    assert.deepEqual(
      JSON.parse(spec.input),
      claudeUserFrame(f.request.message),
    );
    for (const reply of [
      {
        type: 'result',
        is_error: false,
        subtype: 'success',
        parent_tool_use_id: 'child',
        result: 'Child',
      },
      {
        type: 'result',
        is_error: false,
        subtype: 'success',
        result: answers[launches++],
      },
    ])
      await consume(JSON.stringify(reply), () => {});
  });
  t.after(() => f.close());
  const agent = await createAgentClaudeCode({ executable }, f.context);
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

for (const output of [undefined, null, [], { wrong: true }]) {
  test(`Claude classifies invalid output ${JSON.stringify(output)} without a second launch`, async (t) => {
    let launches = 0;
    const f = await claudeAgentFixture(async (_spec, consume) => {
      launches++;
      await consume(
        JSON.stringify({
          type: 'result',
          is_error: false,
          subtype: 'success',
          result: output,
        }),
        () => {},
      );
    });
    t.after(() => f.close());
    const agent = await createAgentClaudeCode({ executable }, f.context);
    await assert.rejects(f.execute(agent), AgentOutputError);
    assert.equal(launches, 1);
    const records = await readAgentRecords(f.context.directory, 0, 100, true);
    assert.equal(records.recording, 'closed');
    assert.deepEqual(records.items.at(-1)?.event, {
      type: 'run.finished',
      status: 'completed',
      nativeStatus: 'success',
    });
  });
}

for (const message of ['/context', '/review-skill']) {
  test(
    'Claude sends literal task ' + message + ' with its Skill tool enabled',
    async (t) => {
      const f = await claudeAgentFixture(async (spec, consume) => {
        assert.deepEqual(JSON.parse(spec.input), claudeUserFrame(message));
        for (const option of [
          '--tools',
          '--disallowedTools',
          '--disable-slash-commands',
        ])
          assert(!spec.args.includes(option));
        await consume(
          JSON.stringify({
            type: 'result',
            is_error: false,
            subtype: 'success',
            result: 'Task completed.',
          }),
          () => {},
        );
      });
      t.after(() => f.close());
      const agent = await createAgentClaudeCode({ executable }, f.context);
      assert.deepEqual(await f.execute(agent, { ...f.request, message }), {
        text: 'Task completed.',
      });
    },
  );
}

test('Claude rejects an older CLI before submitting a model task', async (t) => {
  const f = await claudeAgentFixture(async () => {
    assert.fail('must not submit to an older CLI');
  }, '2.1.247 (Claude Code)');
  t.after(() => f.close());
  const agent = await createAgentClaudeCode({ executable }, f.context);
  await assert.rejects(f.execute(agent), /Claude Code 2\.1\.248 or newer/);
});

test('Claude uses the host launcher for version preflight with a distinct cancellation scope', async (t) => {
  const signals: AbortSignal[] = [];
  const f = await agentFixture(async (spec, consume, context) => {
    signals.push(context.signal);
    assert.equal(spec.args[0], executable);
    if (spec.args.at(-1) === '--version') {
      assert.equal(spec.input, '');
      await consume('2.1.248 (Claude Code)', () => {});
      return;
    }
    assert.deepEqual(
      JSON.parse(spec.input),
      claudeUserFrame(f.request.message),
    );
    await consume(
      '{"type":"result","is_error":false,"subtype":"success","result":"Task completed."}',
      () => {},
    );
  });
  t.after(() => f.close());
  const executable = join(f.root, 'host-virtual-cli.cjs');
  const agent = await createAgentClaudeCode({ executable }, f.context);
  assert.deepEqual(await f.execute(agent), { text: 'Task completed.' });
  assert.equal(signals.length, 2);
  assert.notEqual(signals[0], signals[1]);
});

test('Claude rejects another working tree for a captured edit before launch', async (t) => {
  const f = await agentFixture();
  t.after(() => f.close());
  const agent = await createAgentClaudeCode(
    { executable, options: ['--worktree=another-checkout'] },
    f.context,
  );
  await assert.rejects(
    f.execute(agent, {
      cwd: f.directory,
      message: 'Edit',
      capture: ['candidate'],
    }),
    /workspace editing requires a fresh local session/,
  );
});

test('Claude retries a confirmed missing native conversation from its workspace checkpoint', async (t) => {
  let runs = 0;
  const f = await claudeAgentFixture(async (spec, consume) => {
    runs++;
    assert.equal(spec.args.includes('--session-id'), runs === 1);
    if (runs === 2) {
      assert.equal(spec.args[spec.args.indexOf('--resume') + 1], 's1');
      await consume(
        JSON.stringify({
          type: 'result',
          session_id: 's1',
          subtype: 'error_during_execution',
          is_error: true,
          errors: ['No conversation found with session ID: s1'],
        }),
        () => {},
      );
      return;
    }
    assert(!spec.args.includes('--resume'));
    await consume(
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: runs === 1 ? 'Partial' : 'Done',
        session_id: 's1',
      }),
      () => {},
    );
  });
  t.after(f.close);
  const agent = await createAgentClaudeCode(
    { executable, options: ['--session-id', 's1'] },
    f.context,
  );
  const result = await f.execute(
    agent,
    {
      ...f.request,
      tools: [
        {
          name: 'submit',
          description: 'Submit a response',
          inputSchema: { type: 'object' },
        },
      ],
    },
    f.context.extend({
      agentDelivery: {
        missingDelivery: (_calls, text) =>
          text === 'Done' ? undefined : 'Finish the response.',
      },
    }),
  );
  assert.equal(result.text, 'Done');
  assert.equal(runs, 3);
});

test('Claude reuses the delivered session without replaying its initial session selectors', async (t) => {
  for (const selector of [
    ['--session-id', 'chosen'],
    ['--session-id=chosen'],
    ['--resume', 'prior', '--fork-session'],
  ]) {
    const calls: string[][] = [];
    const f = await claudeAgentFixture(async (spec, consume) => {
      calls.push(
        spec.args.slice(spec.args.indexOf('--forward-subagent-text') + 1),
      );
      assert.equal(
        spec.args.includes('--resume') &&
          spec.args[spec.args.indexOf('--resume') + 1] === 's1',
        calls.length === 2,
      );
      await consume(
        JSON.stringify({
          type: 'result',
          is_error: false,
          subtype: 'success',
          session_id: 's1',
          result: calls.length === 1 ? 'Partial' : 'Done',
        }),
        () => {},
      );
    });
    t.after(f.close);
    const unrelated = ['--model', 'test-model'];
    const agent = await createAgentClaudeCode(
      { executable, options: [...selector, ...unrelated] },
      f.context,
    );
    const result = await f.execute(
      agent,
      f.request,
      f.context.extend({
        agentDelivery: {
          missingDelivery: (_calls, text) =>
            text === 'Done' ? undefined : 'Finish.',
        },
      }),
    );
    assert.equal(result.text, 'Done');
    assert.deepEqual(calls, [[...selector, ...unrelated], unrelated]);
  }
});
