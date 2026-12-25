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
import {
  access,
  chmod,
  mkdir,
  readFile,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { createAgentDsh } from '../../src/plugins/agent-dsh/service.js';
import {
  agentFixture,
  capturedFile,
  mockAgentEnvironment,
} from '../fixtures/agent-execution.js';
import { readAgentRecords } from '../../src/runtime/storage/agent-records.js';
import { prepareAgentProject } from '../../src/plugins/shared/agent-editing/project.js';
import { Manager } from '../../src/runtime/manager/index.js';

test('DSH reopens a saved session from its original cwd with only the new call’s files', async (t) => {
  let original = '';
  let started!: () => void;
  let release!: () => void;
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = await agentFixture(async (spec, consume, context) => {
    const directory = context.agentProject!;
    const sessionId = spec.input === 'Independent' ? 'other' : 'saved';
    if (spec.input === 'First') {
      original = directory;
      assert(!spec.args.includes('--session-id'));
      await writeFile(join(directory, 'scratch.txt'), 'private to first call');
    } else if (spec.input === 'Independent') {
      assert.notEqual(directory, original);
      assert.equal(
        await readFile(join(directory, 'candidate/input.txt'), 'utf8'),
        'original',
      );
    } else {
      assert.equal(directory, original);
      assert(spec.args.includes('--session-id=saved'));
      assert.equal(
        await readFile(join(directory, 'current.txt'), 'utf8'),
        'second call',
      );
      for (const name of ['scratch.txt', 'candidate/input.txt'])
        await assert.rejects(access(join(directory, name)), { code: 'ENOENT' });
      started();
      await released;
    }
    await consume(JSON.stringify({ type: 'session', sessionId }), () => {});
    await consume(
      JSON.stringify({
        type: 'final',
        sessionId,
        reason: { kind: 'completed' },
        text: 'Done',
      }),
      () => {},
    );
  });
  t.after(f.close);
  const otherManager = new Manager({
    ...f.manager.options,
    context: f.context,
  });
  t.after(() => otherManager.dispose());
  const current = await prepareAgentProject(
    otherManager.experimentContext('Second', f.owner),
    'New instructions',
    { 'current.txt': 'second call' },
    [],
    [],
  );
  async function execute(message: string, cwd: string, resume = false) {
    const scope = (
      message === 'Second' ? otherManager.experimentContext(message) : f.context
    ).extend({
      callId: message,
      directory: join(f.root, message),
    });
    const backend = await createAgentDsh(
      {
        executable: process.execPath,
        options: resume ? ['--session-id=saved'] : [],
      },
      scope,
    );
    return f.execute(backend, { message, cwd }, scope);
  }
  await execute('First', f.directory);
  await assert.rejects(access(original), { code: 'ENOENT' });
  const second = execute('Second', current, true);
  try {
    await Promise.race([running, second]);
    await assert.rejects(
      execute('Concurrent', f.directory, true),
      /session workspace is in use/i,
    );
    await execute('Independent', f.directory);
  } finally {
    release();
  }
  assert.equal((await second).text, 'Done');
  await assert.rejects(access(original), { code: 'ENOENT' });
});

test('DSH cleans the private project after a failed launch without following new links', async (t) => {
  let project = '';
  const f = await agentFixture(async (_spec, _consume, context) => {
    project = context.agentProject!;
    const locked = join(project, 'locked');
    await mkdir(locked);
    await symlink(f.directory, join(locked, 'external'), 'junction');
    // Sibling removals can still complete after the first permission failure.
    for (let i = 0; i < 4; i++) {
      const sibling = join(project, 'sibling-' + i);
      await mkdir(sibling);
      await writeFile(join(sibling, 'input.txt'), 'private');
    }
    await chmod(locked, 0o500);
    throw new Error('DSH failed');
  });
  t.after(f.close);
  const agent = await createAgentDsh(
    { executable: process.execPath },
    f.context,
  );
  await assert.rejects(f.execute(agent), /DSH failed/);
  await assert.rejects(access(project), { code: 'ENOENT' });
  assert.equal(
    await readFile(join(f.directory, 'candidate/input.txt'), 'utf8'),
    'original',
  );
});

test('DSH can adopt an announced session after a settled failure and blocks adoption after an unconfirmed failure', async (t) => {
  for (const unknown of [false, true]) {
    let original = '';
    let launches = 0;
    const f = await agentFixture(async (spec, consume, context) => {
      launches++;
      const directory = context.agentProject!;
      await consume(
        JSON.stringify({ type: 'session', sessionId: 'announced' }),
        () => {},
      );
      if (launches === 1) {
        original = directory;
        assert(!spec.args.includes('--session-id'));
        await assert.rejects(
          continueSession('overlap'),
          /session workspace is in use/i,
        );
        throw Object.assign(
          new Error('Stopped after session creation'),
          unknown ? { status: 'unknown' } : {},
        );
      }
      assert.equal(directory, original);
      assert.equal(
        await readFile(join(directory, 'current.txt'), 'utf8'),
        'new input',
      );
      await assert.rejects(access(join(directory, 'candidate/input.txt')), {
        code: 'ENOENT',
      });
      await consume(
        JSON.stringify({
          type: 'final',
          sessionId: 'announced',
          reason: { kind: 'completed' },
          text: 'Resumed',
        }),
        () => {},
      );
    });
    t.after(f.close);
    const first = await createAgentDsh(
      { executable: process.execPath },
      f.context,
    );
    const cwd = await prepareAgentProject(
      f.owner,
      'Read the new input.',
      { 'current.txt': 'new input' },
      [],
      [],
    );
    async function continueSession(callId: string) {
      const scope = f.context.extend({
        callId,
        directory: join(f.root, callId),
      });
      const next = await createAgentDsh(
        {
          executable: process.execPath,
          options: ['--session-id', 'announced'],
        },
        scope,
      );
      return f.execute(next, { cwd, message: 'Continue' }, scope);
    }
    await assert.rejects(f.execute(first), /Stopped after session creation/);
    const continued = continueSession('next');
    if (unknown) {
      await assert.rejects(continued, /session workspace is in use/i);
      assert.equal(launches, 1);
    } else {
      assert.equal((await continued).text, 'Resumed');
      await assert.rejects(access(original), { code: 'ENOENT' });
    }
  }
});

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
        text: '  Task completed.\n',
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
  assert.deepEqual(await f.execute(agent), { text: '  Task completed.\n' });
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
  assert.equal(final.text, '  Task completed.\n');
});

test('DSH captures workspace edits with an empty final reply', async (t) => {
  const f = await agentFixture(async (_spec, consume, context) => {
    assert(context.agentProject);
    await writeFile(
      join(context.agentProject, 'candidate/input.txt'),
      'edited',
    );
    for (const event of [
      { type: 'session', sessionId: 's1' },
      {
        type: 'final',
        sessionId: 's1',
        reason: { kind: 'completed' },
        text: '',
      },
    ])
      await consume(JSON.stringify(event), () => {});
  });
  t.after(() => f.close());
  const agent = await createAgentDsh(
    { executable: process.execPath },
    f.context,
  );
  const result = await f.execute(agent, {
    ...f.request,
    capture: ['candidate'],
  });
  assert.equal(result.text, '');
  assert.equal(await capturedFile(f.context, result, 'input.txt'), 'edited');
  assert.equal(
    await readFile(join(f.directory, 'candidate/input.txt'), 'utf8'),
    'original',
  );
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
