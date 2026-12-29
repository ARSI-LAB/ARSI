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
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JsonObject } from '../../src/contracts/index.js';
import {
  FileAgentRecorder,
  readAgentRecords,
  readAgentPayload,
  readAgentTrace,
} from '../../src/runtime/storage/agent-records.js';
import { agentFixture } from '../fixtures/agent-execution.js';

test('record pagination reaches beyond the former 4 MiB prefix without dropping full payloads', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-agent-records-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const writer = new FileAgentRecorder(root);
  for (let index = 0; index < 5000; index++)
    writer.record({
      runId: 'main',
      event: {
        type: 'message.completed',
        messageId: String(index),
        role: 'assistant',
        text: 'x'.repeat(1000),
      },
    });
  const text = '完整内容'.repeat(20000);
  writer.record({
    runId: 'main',
    event: {
      type: 'message.completed',
      messageId: 'large',
      role: 'assistant',
      text,
    },
  });
  writer.record({
    runId: 'main',
    event: { type: 'run.finished', status: 'completed' },
  });
  await writer.close();
  const page = await readAgentRecords(root, 4999, 100, true);
  assert.equal(page.total, 5002);
  assert.equal(page.items[0]?.sequence, 5000);
  const large = page.items[1]!;
  assert.deepEqual(large.event, {
    type: 'message.completed',
    messageId: 'large',
    role: 'assistant',
    text: '',
  });
  assert(large.payload);
  assert.equal(
    JSON.parse((await readAgentPayload(root, large.payload.ref)).toString())
      .text,
    text,
  );
  assert.equal(page.recording, 'closed');
  await assert.rejects(readAgentPayload(root, '../events.jsonl'), /Invalid/);
});

test('an interrupted trailing append exposes only complete records', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-agent-interrupted-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const writer = new FileAgentRecorder(root);
  writer.record({
    runId: 'main',
    event: { type: 'run.started', backend: 'test', parentRunId: null },
  });
  await writer.close();
  await appendFile(join(root, 'agent', 'events.jsonl'), '{"sequence":2');
  const page = await readAgentRecords(root, 0, 100, true);
  assert.equal(page.items.length, 1);
  assert.equal(page.recording, 'interrupted');
});

test('bounded traces retain deferred payload references and later records without opening an oversized body', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-trace-budget-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const recorder = new FileAgentRecorder(root);
  recorder.record({
    runId: 'main',
    event: {
      type: 'message.completed',
      messageId: 'big',
      role: 'assistant',
      text: 'oversized'.repeat(2048),
    },
  });
  recorder.record({
    runId: 'main',
    event: { type: 'run.finished', status: 'completed' },
  });
  await recorder.close();
  const [big] = (await readAgentRecords(root, 0, 2, true)).items;
  await rm(join(root, 'agent', 'payloads', big.payload!.ref));
  await assert.rejects(readAgentTrace(root), { code: 'ENOENT' });
  const budget = { remaining: 1024, truncated: false };
  const trace = await readAgentTrace(root, budget, t.signal);
  const lines = trace
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(lines[0].payload.ref, big.payload!.ref);
  assert.equal(lines[1].type, 'run.finished');
  assert.equal(budget.remaining, 1024 - Buffer.byteLength(trace));
  assert.equal(budget.truncated, true);
  const small = { remaining: 8, truncated: false };
  assert.equal(await readAgentTrace(root, small, t.signal), '');
  assert.equal(small.truncated, true);
  await assert.rejects(
    readAgentTrace(
      root,
      budget,
      AbortSignal.abort(new Error('trace cancelled')),
    ),
    /trace cancelled/,
  );
});

test('agent records require a positive integral backend round', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-agent-round-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const writer = new FileAgentRecorder(root);
  const observation = {
    runId: 'main',
    event: { type: 'task.submitted', text: 'Task' },
  } as const;
  try {
    for (const round of [0, 1.5])
      assert.throws(() => writer.record(observation, round), /round/);
    writer.record(observation);
  } finally {
    await writer.close();
  }
  await appendFile(
    join(root, 'agent', 'events.jsonl'),
    JSON.stringify({
      sequence: 2,
      ...observation,
      type: observation.event.type,
      recordedAt: new Date().toISOString(),
      payload: null,
    }) + '\n',
  );
  const page = await readAgentRecords(root, 0, 100, true);
  assert.deepEqual(
    page.items.map((record) => record.round),
    [1],
  );
  assert.equal(page.recording, 'interrupted');
  await assert.rejects(readAgentTrace(root), /round/);
});

test('an Agent without trace adaptation succeeds when the recording directory cannot be created', async (t) => {
  const f = await agentFixture();
  t.after(() => f.close());
  await writeFile(join(f.context.directory, 'agent'), 'blocked');
  assert.deepEqual(
    await f.execute({
      async execute(_input, context) {
        assert.equal(context.signal.aborted, false);
        return { text: 'accepted' };
      },
      async dispose() {},
    }),
    { text: 'accepted' },
  );
});

test('an append failure disables recording without cancelling execution or changing its result', async (t) => {
  const f = await agentFixture();
  t.after(() => f.close());
  assert.deepEqual(
    await f.execute({
      async execute(_input, context) {
        context.event.emit('rsi/agent-observation', {
          runId: 'main',
          event: { type: 'run.started', backend: 'test', parentRunId: null },
        });
        await rm(join(f.context.directory, 'agent', 'payloads'), {
          recursive: true,
        });
        context.event.emit('rsi/agent-observation', {
          runId: 'main',
          event: {
            type: 'message.completed',
            messageId: 'large',
            role: 'assistant',
            text: 'x'.repeat(10000),
          },
        });
        context.event.emit('rsi/agent-observation', {
          runId: 'main',
          event: { type: 'run.finished', status: 'completed' },
        });
        assert.equal(context.signal.aborted, false);
        return { text: 'accepted' };
      },
      async dispose() {},
    }),
    { text: 'accepted' },
  );
  const records = await readAgentRecords(f.context.directory, 0, 100, true);
  assert.equal(records.items.length, 1);
  assert.equal(records.recording, 'interrupted');
});

test('a close failure cannot replace a successful result', async (t) => {
  const f = await agentFixture();
  t.after(() => f.close());
  const originalClose = FileAgentRecorder.prototype.close;
  t.mock.method(
    FileAgentRecorder.prototype,
    'close',
    async function (this: FileAgentRecorder) {
      await originalClose.call(this, false);
      throw new Error('Disk sync failed');
    },
  );
  assert.deepEqual(
    await f.execute({
      async execute() {
        return { text: 'accepted' };
      },
      async dispose() {},
    }),
    { text: 'accepted' },
  );
});

test('unconfirmed process cleanup remains unknown when closing the record also fails', async (t) => {
  const f = await agentFixture();
  t.after(() => f.close());
  const unknown = Object.assign(
    new Error('Process stop could not be confirmed'),
    { status: 'unknown' },
  );
  const originalClose = FileAgentRecorder.prototype.close;
  t.mock.method(
    FileAgentRecorder.prototype,
    'close',
    async function (this: FileAgentRecorder) {
      await originalClose.call(this, false);
      throw new Error('Disk sync failed');
    },
  );
  await assert.rejects(
    f.execute({
      async execute() {
        throw unknown;
      },
      async dispose() {},
    }),
    (error) => error === unknown,
  );
});

for (const outcome of ['invalid output', 'cancelled'] as const) {
  test(`recording failure does not hide ${outcome}`, async (t) => {
    const f = await agentFixture();
    t.after(() => f.close());
    await writeFile(join(f.context.directory, 'agent'), 'blocked');
    const controller = new AbortController();
    await assert.rejects(
      f.execute(
        {
          async execute(): Promise<JsonObject> {
            if (outcome === 'cancelled')
              controller.abort(new Error('User cancelled'));
            return outcome === 'invalid output' ? {} : { text: 'late result' };
          },
          async dispose() {},
        },
        f.request,
        f.context.extend({ signal: controller.signal }),
      ),
      outcome === 'invalid output'
        ? /Agent reply text must be a string/
        : /User cancelled/,
    );
  });
}
