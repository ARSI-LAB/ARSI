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
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { JsonObject } from '../../src/contracts/index.js';
import { createAgentTrae } from '../../src/plugins/agent-trae/service.js';
import { prepareAgentProject } from '../../src/plugins/shared/agent-editing/project.js';
import { readAgentRecords } from '../../src/runtime/storage/agent-records.js';
import { object } from '../../src/shared/json.js';
import {
  agentFixture,
  capturedFile,
  mockAgentEnvironment,
} from '../fixtures/agent-execution.js';

test('TRAE edits a private project and records unphased replies separately for each thread', async (t) => {
  mockAgentEnvironment(t, {
    TRAECLI_HOME: 'custom-cli-home',
    TRAECLI_HOST: 'https://trae.example.org',
    DEMO_MODEL_API_KEY: 'fixture-only',
  });
  const options = ['-c', 'model_provider="demo"', '-c', 'model="demo-model"'];
  const f = await agentFixture(async (spec, consume, scope) => {
    const project = scope.agentProject;
    assert(project);
    assert.equal(spec.env?.TRAECLI_HOME, 'custom-cli-home');
    assert.equal(spec.env?.TRAECLI_HOST, 'https://trae.example.org');
    assert.equal(spec.env?.DEMO_MODEL_API_KEY, 'fixture-only');
    assert(!spec.args.join(' ').includes('fixture-only'));
    assert(!spec.args.includes('personal_user_login'));
    assert.deepEqual(spec.args.slice(-options.length - 2), [
      'app-server',
      '--stdio',
      ...options,
    ]);
    const role = join(project, '.trae', 'agents', 'scout.toml');
    assert(
      spec.args.includes(`agents.scout.config_file=${JSON.stringify(role)}`),
    );
    assert(spec.args.includes('agents.max_depth=1'));
    const instructions = await readFile(role, 'utf8');
    assert.match(instructions, /Review the project/);
    assert.match(instructions, /multi_agent = false/);
    assert.match(instructions, /multi_agent_v2 = false/);
    const sent: JsonObject[] = [];
    const emit = (value: JsonObject) =>
      consume(JSON.stringify(value), (msg) => sent.push(object(msg)));
    const reply = (threadId: string, id: string, phase: string | null) =>
      emit({
        method: 'item/completed',
        params: {
          threadId,
          item: { type: 'agentMessage', id, text: id, phase },
        },
      });
    const complete = (threadId: string) =>
      emit({
        method: 'turn/completed',
        params: { threadId, turn: { status: 'completed' } },
      });
    await emit({ id: 1, result: {} });
    const start = object(sent.at(-1)?.params);
    assert.equal('sandbox' in start, false);
    assert.equal('approvalPolicy' in start, false);
    assert.equal(start.cwd, project);
    await emit({
      id: 2,
      result: { thread: { id: 'parent' }, model: 'demo-model' },
    });
    assert.equal(sent.at(-1)?.method, 'turn/start');
    const spawn = async (senderThreadId: string, child: string) => {
      for (const method of ['item/started', 'item/completed'])
        await emit({
          method,
          params: {
            threadId: senderThreadId,
            item: {
              type: 'collabAgentToolCall',
              id: 'spawn-' + child,
              tool: 'spawnAgent',
              agentRole: 'scout',
              senderThreadId,
              receiverThreadIds: [child],
            },
          },
        });
    };
    await spawn('parent', 'child');
    await spawn('sibling', 'early');
    await spawn('unrelated', 'outside');
    assert(!sent.some((m) => m.method === 'thread/agent/close'));
    await spawn('parent', 'sibling');
    await spawn('child', 'nested');
    await emit({
      method: 'thread/started',
      params: { thread: { id: 'nested', parentThreadId: 'child' } },
    });
    await emit({
      method: 'thread/started',
      params: { thread: { id: 'other', parentThreadId: 'sibling' } },
    });
    assert.deepEqual(
      sent
        .filter((m) => m.method === 'thread/agent/close')
        .map((m) => m.params),
      [
        { threadId: 'parent', targetAgentThreadId: 'early' },
        { threadId: 'parent', targetAgentThreadId: 'nested' },
        { threadId: 'parent', targetAgentThreadId: 'other' },
      ],
    );
    await reply('parent', 'reading', null);
    await emit({
      method: 'item/started',
      params: { threadId: 'parent', item: { id: 'edit', type: 'fileChange' } },
    });
    await writeFile(join(project, 'candidate/input.txt'), 'edited');
    await reply('parent', 'progress', 'partial_answer');
    await reply('parent', 'done', null);
    await reply('child', 'child reply', null);
    await emit({
      method: 'item/completed',
      params: {
        threadId: 'parent',
        item: { id: 'edit', type: 'fileChange', status: 'completed' },
      },
    });
    await complete('child');
    await complete('parent');
  });
  t.after(f.close);
  const prompt = join(f.root, 'scout.md');
  await writeFile(prompt, 'Review the project.');
  const cwd = await prepareAgentProject(
    f.owner,
    'Edit the file.',
    { 'candidate/input.txt': 'original' },
    [],
    [{ name: 'scout', description: 'Reviewer', prompt }],
  );
  const agent = await createAgentTrae(
    { executable: process.execPath, options },
    f.context,
  );
  const result = await f.execute(agent, {
    ...f.request,
    cwd,
    capture: ['candidate'],
  });
  assert.equal(result.text, 'done');
  assert.equal(await capturedFile(f.context, result, 'input.txt'), 'edited');
  assert.equal(
    await readFile(join(cwd, 'candidate/input.txt'), 'utf8'),
    'original',
  );
  const records = await readAgentRecords(f.context.directory, 0, 100, true);
  assert.equal(records.gaps, 0);
  assert.deepEqual(records.finalResponses.map((r) => r.runId).sort(), [
    'child',
    'main',
  ]);
  assert(
    records.items.some(
      (r) =>
        r.runId === 'child' &&
        r.event.type === 'run.started' &&
        r.event.backend === 'agent.trae' &&
        r.event.role === 'scout',
    ),
  );
  assert.deepEqual(
    records.items.flatMap(({ event }) =>
      event.type === 'message.completed' && event.phase === 'commentary'
        ? [event.text]
        : [],
    ),
    ['reading', 'progress'],
  );
});

for (const mode of ['exit', 'cancel'] as const) {
  test(`TRAE records completed messages as commentary on ${mode} before turn completion`, async (t) => {
    const controller = new AbortController();
    const failure = new Error(`fixture ${mode}`);
    const f = await agentFixture(async (_, consume) => {
      for (const message of [
        { id: 1, result: {} },
        { id: 2, result: { thread: { id: 'parent' } } },
        ...['parent', 'child'].map((threadId) => ({
          method: 'item/completed',
          params: {
            threadId,
            item: { id: 'm', type: 'agentMessage', text: threadId },
          },
        })),
      ])
        await consume(JSON.stringify(message), () => {});
      if (mode === 'cancel') controller.abort(failure);
      throw failure;
    });
    t.after(f.close);
    const agent = await createAgentTrae(
      { executable: process.execPath },
      f.context,
    );
    await assert.rejects(
      f.execute(
        agent,
        f.request,
        f.context.extend({ signal: controller.signal }),
      ),
      (error) => error === failure,
    );
    const records = await readAgentRecords(f.context.directory, 0, 100, true);
    assert.deepEqual(records.finalResponses, []);
    assert.deepEqual(
      records.items.flatMap(({ runId, event }) =>
        event.type === 'message.completed'
          ? [[runId, event.phase, event.text]]
          : [],
      ),
      [
        ['main', 'commentary', 'parent'],
        ['child', 'commentary', 'child'],
      ],
    );
  });
}

test('TRAE keeps incomplete replies out of final responses and redacts errors without replaying a submitted turn', async (t) => {
  mockAgentEnvironment(t, { RSI_TEST_TRAE_MODEL: 'private-model' });
  let launches = 0;
  const f = await agentFixture(async (spec, consume) => {
    launches++;
    assert(spec.args.includes('model="private-model"'));
    for (const message of [
      { id: 1, result: {} },
      { id: 2, result: { thread: { id: 't' } } },
      {
        method: 'item/completed',
        params: {
          threadId: 't',
          item: { type: 'agentMessage', id: 'm', text: 'partial' },
        },
      },
      {
        method: 'turn/completed',
        params: {
          threadId: 't',
          turn: {
            status: 'failed',
            error: { message: 'denied private-model' },
          },
        },
      },
    ])
      await consume(JSON.stringify(message), () => {});
  });
  t.after(f.close);
  const agent = await createAgentTrae(
    {
      executable: process.execPath,
      options: ['-c', 'model="${RSI_TEST_TRAE_MODEL}"'],
    },
    f.context,
  );
  await assert.rejects(f.execute(agent), (error: Error) => {
    assert.match(error.message, /TRAE CLI turn failed.*denied/);
    assert.doesNotMatch(error.message, /private-model/);
    return true;
  });
  assert.equal(launches, 1);
  const records = await readAgentRecords(f.context.directory, 0, 100, true);
  assert.deepEqual(records.finalResponses, []);
  assert.doesNotMatch(JSON.stringify(records), /private-model/);
});
