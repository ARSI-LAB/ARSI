import test from 'node:test';
import { access, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { createAgentOpenCode } from '../../src/plugins/agent-opencode/service.js';
import {
  agentFixture,
  capturedFile,
  mockAgentEnvironment,
} from '../fixtures/agent-execution.js';
import { readAgentRecords } from '../../src/runtime/storage/agent-records.js';
import { prepareAgentProject } from '../../src/plugins/shared/agent-editing/project.js';

test('OpenCode records its V2 parts and returns only the stopped final message', async (t) => {
  const nativeConfig = String.raw`{
    // Provider and instruction settings may come from native JSONC.
    "instructions": {env:ARSI_REVIEW_RULES},
    "provider": {"custom": {
      "options": {"baseURL": "https://example.test/v1",},
      "name": "Keep \"quoted\" text and /* literal */",
    },},
  }`;
  const nativeRules = '["./review-instructions.md"]';
  const localConfig = '{"instructions":["./local-instructions.md"]}';
  mockAgentEnvironment(t, {
    OPENCODE_CONFIG_CONTENT: nativeConfig,
    ARSI_REVIEW_RULES: nativeRules,
    OPENCODE_DISABLE_PROJECT_CONFIG: undefined,
  });
  const f = await agentFixture(async (spec, consume, context) => {
    assert.equal(spec.input, f.request.message);
    assert.equal(spec.env?.PWD, context.agentProject);
    assert.equal(spec.env?.OPENCODE_CONFIG_CONTENT, nativeConfig);
    assert.equal(spec.env?.ARSI_REVIEW_RULES, nativeRules);
    assert.deepEqual(spec.args.slice(-7), [
      'run',
      '--standalone',
      '--format',
      'json',
      '--archived',
      '--model',
      'provider/model#high',
    ]);
    for (const event of [
      {
        type: 'tool_use',
        sessionID: 's1',
        part: {
          id: 'p1',
          tool: 'read',
          state: {
            status: 'completed',
            input: { path: 'candidate/input.txt' },
            output: 'original',
            time: { start: 1000, end: 3500 },
          },
        },
      },
      {
        type: 'text',
        sessionID: 's1',
        part: { id: 'text1', messageID: 'm1', text: '{"answer":' },
      },
      {
        type: 'text',
        sessionID: 'child',
        part: { id: 'child-text', messageID: 'm1', text: 'Child reply' },
      },
      {
        type: 'step_finish',
        sessionID: 'child',
        part: { id: 'child-finish', messageID: 'm1', reason: 'stop' },
      },
      {
        type: 'text',
        sessionID: 's1',
        part: { id: 'text2', messageID: 'm1', text: '"ok"}' },
      },
      {
        type: 'step_finish',
        sessionID: 's1',
        part: {
          id: 'finish1',
          messageID: 'm1',
          reason: 'stop',
          tokens: { input: 10, output: 5 },
        },
      },
    ])
      await consume(JSON.stringify(event), () => {});
  });
  t.after(() => f.close());
  const cwd = await prepareAgentProject(
    f.owner,
    'Read context and edit candidate only when authorized.',
    {
      'candidate/input.txt': 'original',
      'opencode.json': localConfig,
      'local-instructions.md': 'Local instructions',
    },
    [],
    [],
  );
  const agent = await createAgentOpenCode(
    {
      executable: process.execPath,
      options: ['--model', 'provider/model#high'],
    },
    f.context,
  );
  assert.deepEqual(await f.execute(agent, { ...f.request, cwd }), {
    text: '{"answer":"ok"}',
  });
  await assert.rejects(access(join(cwd, 'opencode.jsonc')), {
    code: 'ENOENT',
  });
  assert.equal(process.env.OPENCODE_CONFIG_CONTENT, nativeConfig);
  assert.equal(
    await readFile(join(cwd, 'AGENTS.md'), 'utf8'),
    'Read context and edit candidate only when authorized.\n',
  );
  const records = await readAgentRecords(f.context.directory, 0, 100, true);
  assert.deepEqual(records.submitted?.event, {
    type: 'task.submitted',
    text: f.request.message,
  });
  assert.deepEqual(records.items.at(-1)?.event, {
    type: 'run.finished',
    status: 'completed',
    nativeStatus: 'stop',
  });
  const final = records.items.find(
    (item) =>
      item.sequence ===
      records.finalResponses.find(({ runId }) => runId === 'main')?.sequence,
  );
  assert.deepEqual(final?.event, {
    type: 'message.completed',
    messageId: 'm1',
    role: 'assistant',
    text: '{"answer":"ok"}',
    phase: 'final_answer',
  });
  const childFinal = records.items.find(
    (item) =>
      item.sequence ===
      records.finalResponses.find(({ runId }) => runId === 'child')?.sequence,
  )?.event;
  assert.equal(childFinal?.type, 'message.completed');
  assert.equal(childFinal.text, 'Child reply');
  assert(
    records.items.some(
      (r) =>
        r.event.type === 'tool.completed' &&
        r.event.toolCallId === 'p1' &&
        r.event.durationMs === 2500,
    ),
  );
});

test('OpenCode returns free text and captures edits from the task workspace', async (t) => {
  mockAgentEnvironment(t, {
    OPENCODE_CONFIG: undefined,
    OPENCODE_CONFIG_CONTENT: undefined,
    OPENCODE_DISABLE_PROJECT_CONFIG: undefined,
  });
  let final: string | undefined = '  Updated the candidate.\n';
  const f = await agentFixture(async (spec, consume, context) => {
    assert(context.agentProject);
    assert.notEqual(context.agentProject, f.directory);
    assert.equal(spec.env?.PWD, context.agentProject);
    assert.equal(spec.input, f.request.message);
    await writeFile(
      join(context.agentProject!, 'candidate/input.txt'),
      'edited',
    );
    if (final !== undefined)
      await consume(
        JSON.stringify({
          type: 'text',
          sessionID: 's1',
          part: { messageID: 'm1', text: final },
        }),
        () => {},
      );
    await consume(
      JSON.stringify({
        type: 'step_finish',
        sessionID: 's1',
        part: { messageID: 'm1', reason: 'stop' },
      }),
      () => {},
    );
  });
  t.after(() => f.close());
  const agent = await createAgentOpenCode(
    { executable: process.execPath },
    f.context,
  );
  const input = {
    cwd: f.directory,
    message: f.request.message,
    capture: ['candidate'],
  };
  const result = await f.execute(agent, input);
  assert.equal(result.text, final);
  assert.equal(await capturedFile(f.context, result, 'input.txt'), 'edited');
  assert.equal(
    await readFile(join(f.directory, 'candidate/input.txt'), 'utf8'),
    'original',
  );
  final = undefined;
  assert.equal(
    (await f.execute(agent, input, f.context.extend({ callId: 'second' })))
      .text,
    '',
  );
  const records = await readAgentRecords(f.context.directory, 0, 100, true);
  assert.deepEqual(records.submitted?.event, {
    type: 'task.submitted',
    text: input.message,
  });
});

test('OpenCode rejects a native worktree or directory override for a captured edit', async (t) => {
  const f = await agentFixture();
  t.after(() => f.close());
  for (const flag of [
    '--worktree=another-checkout',
    '-w=another-checkout',
    '--dir=another-directory',
  ]) {
    const agent = await createAgentOpenCode(
      { executable: process.execPath, options: [flag] },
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
  }
});

test('OpenCode forks the delivered session without replaying its initial session selectors', async (t) => {
  for (const selector of [
    ['--session', 'chosen'],
    ['--session=chosen'],
    ['-s', 'chosen'],
    ['-cs', 'chosen', '--fork'],
  ]) {
    const calls: string[][] = [];
    const f = await agentFixture(async (spec, consume) => {
      calls.push(spec.args.slice(spec.args.indexOf('--archived') + 1));
      if (calls.length === 2) {
        await consume(
          JSON.stringify({
            type: 'error',
            sessionID: '',
            error: { message: 'Session not found' },
          }),
          () => {},
        );
        return;
      }
      const text = calls.length === 1 ? 'Partial' : 'Done';
      await consume(
        JSON.stringify({
          type: 'text',
          sessionID: 's1',
          part: { messageID: 'm', text },
        }),
        () => {},
      );
      await consume(
        JSON.stringify({
          type: 'step_finish',
          sessionID: 's1',
          part: { messageID: 'm', reason: 'stop' },
        }),
        () => {},
      );
    });
    t.after(f.close);
    const unrelated = ['--model', 'test/model'];
    const agent = await createAgentOpenCode(
      { executable: process.execPath, options: [...selector, ...unrelated] },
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
    assert.deepEqual(calls, [
      [...selector, ...unrelated],
      ['--session', 's1', '--fork', ...unrelated],
      unrelated,
    ]);
  }
});
