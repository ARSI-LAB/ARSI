import test from 'node:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { createAgentDsh } from '../../src/plugins/agent-dsh/service.js';
import {
  agentFixture,
  capturedFile,
  mockAgentEnvironment,
} from '../fixtures/agent-execution.js';
import { readAgentRecords } from '../../src/runtime/storage/agent-records.js';

test('DSH consumes committed text, thinking, tools, truncation and its native final result', async (t) => {
  mockAgentEnvironment(t, { RSI_TEST_DSH_SESSION: 'existing-session' });
  let executionProject = '';
  const f = await agentFixture(async (spec, consume, context) => {
    assert.equal(spec.input, f.request.message);
    assert(context.agentProject);
    executionProject = context.agentProject;
    const instructions = await readFile(
      join(executionProject, 'AGENTS.md'),
      'utf8',
    );
    assert(
      instructions.includes(
        'Read context and edit candidate only when authorized.',
      ),
    );
    assert.equal(
      await readFile(join(executionProject, 'candidate/input.txt'), 'utf8'),
      'original',
    );
    const patch: unknown = JSON.parse(
      await readFile(spec.args[spec.args.indexOf('--patch') + 1]!, 'utf8'),
    );
    assert(Array.isArray(patch));
    assert.equal(
      patch.find((row) => row.id === 'agent-instructions')?.disabled,
      false,
    );
    assert(!spec.args.includes('--permission-mode'));
    assert.deepEqual(spec.args.slice(-4), [
      '--json',
      '--session-id',
      'existing-session',
      '-',
    ]);
    for (const event of [
      { type: 'session', sessionId: 's1' },
      { type: 'thinking', text: 'Visible reasoning' },
      { type: 'text', text: 'Working', truncated: true },
      {
        type: 'tool_call',
        callId: 't1',
        tool: 'Read',
        input: { path: 'candidate/input.txt' },
      },
      {
        type: 'tool_result',
        callId: 't1',
        result: 'original',
        status: 'completed',
      },
      {
        type: 'final',
        sessionId: 's1',
        reason: { kind: 'completed' },
        text: '{"answer":"ok"}',
      },
    ])
      await consume(JSON.stringify(event), () => {});
  });
  t.after(() => f.close());
  const agent = await createAgentDsh(
    {
      executable: process.execPath,
      options: ['--session-id', '${RSI_TEST_DSH_SESSION}'],
    },
    f.context,
  );
  assert.deepEqual(await f.execute(agent), { text: '{"answer":"ok"}' });
  assert.notEqual(executionProject, f.directory);
  assert.equal(
    await readFile(join(f.directory, 'AGENTS.md'), 'utf8'),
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
    nativeStatus: 'completed',
  });
  assert(records.items.some((r) => r.event?.type === 'observation.gap'));
  assert(records.items.some((r) => r.event?.type === 'tool.completed'));
  const final = records.items.find(
    (item) => item.sequence === records.finalResponses[0]?.sequence,
  )?.event;
  assert.equal(final?.type, 'message.completed');
  assert.equal(final.text, '{"answer":"ok"}');
});

test('DSH returns free text and captures edits from the task workspace', async (t) => {
  let final = '  Updated the candidate.\n';
  const f = await agentFixture(async (spec, consume, context) => {
    assert(context.agentProject);
    assert.notEqual(context.agentProject, f.directory);
    assert.equal(spec.input, f.request.message);
    assert.equal(
      await readFile(join(f.directory, 'AGENTS.md'), 'utf8'),
      'Read context and edit candidate only when authorized.\n',
    );
    await writeFile(
      join(context.agentProject!, 'candidate/input.txt'),
      'edited',
    );
    for (const event of [
      { type: 'session', sessionId: 's1' },
      {
        type: 'final',
        sessionId: 's1',
        reason: { kind: 'completed' },
        text: final,
      },
    ])
      await consume(JSON.stringify(event), () => {});
  });
  t.after(() => f.close());
  const agent = await createAgentDsh(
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
  final = '';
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

test('DSH falls back to the workspace when the headless profile cannot persist a session', async (t) => {
  for (const started of [false, true]) {
    let launches = 0;
    const f = await agentFixture(async (spec, consume) => {
      launches++;
      assert.equal(
        spec.args.filter((arg) => arg === '--session-id').length,
        launches < 3 ? 1 : 0,
      );
      if (launches === 2) {
        if (started)
          await consume(
            JSON.stringify({ type: 'session', sessionId: 's1' }),
            () => {},
          );
        await consume(
          JSON.stringify({
            type: 'error',
            message:
              'headless --session-id requires the sessionPersistence service; the Session would not survive this process',
          }),
          () => {},
        );
        return;
      }
      if (launches > 1)
        assert.match(spec.input, /verified workspace checkpoint/i);
      await consume(
        JSON.stringify({ type: 'session', sessionId: 's1' }),
        () => {},
      );
      await consume(
        JSON.stringify({
          type: 'final',
          sessionId: 's1',
          reason: { kind: 'completed' },
          text: launches === 1 ? 'Partial' : 'Done',
        }),
        () => {},
      );
    });
    t.after(f.close);
    const agent = await createAgentDsh(
      { executable: process.execPath, options: ['--session-id', 's1'] },
      f.context,
    );
    const run = f.execute(
      agent,
      f.request,
      f.context.extend({
        agentDelivery: {
          missingDelivery: (_calls, text) =>
            text === 'Done' ? undefined : 'Finish.',
        },
      }),
    );
    if (started) {
      await assert.rejects(run, /DSH execution failed/);
      assert.equal(launches, 2);
    } else {
      assert.equal((await run).text, 'Done');
      assert.equal(launches, 3);
    }
  }
});
