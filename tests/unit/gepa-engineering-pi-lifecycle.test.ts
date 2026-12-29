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

import { createServer } from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import type { JsonObject } from '../../src/contracts/index.js';
import { object } from '../../src/shared/json.js';
import { runGepa } from '../fixtures/gepa-runtime.js';

function sseChunk(delta: object, finish: string | null): string {
  return (
    'data: ' +
    JSON.stringify({
      id: 'local-fixture',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'fixture',
      choices: [{ index: 0, delta, finish_reason: finish }],
    }) +
    '\n\n'
  );
}
async function localModel(onRequest?: (count: number) => void, readTurns = 4) {
  let requests = 0;
  const seenTools = new Map<string, string>();
  let sockets = 0;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const piece of req) body += String(piece);
    const request = JSON.parse(body);
    requests++;
    onRequest?.(requests);
    for (const message of request.messages ?? [])
      if (message.role === 'tool')
        seenTools.set(message.tool_call_id, String(message.content));
    const tools = [];
    if (requests <= readTurns)
      tools.push(
        ...[0, 1].map((index) => ({
          id: 'read-' + requests + '-' + index,
          type: 'function',
          function: {
            name: 'read',
            arguments: JSON.stringify({
              path: 'candidate/a.md',
              offset: 1,
              limit: 1,
            }),
          },
        })),
      );
    if (requests === readTurns + 1 || (readTurns === 0 && requests % 2 === 1))
      tools.push({
        id: 'write-a',
        type: 'function',
        function: {
          name: 'write',
          arguments: JSON.stringify({ path: 'candidate/a.md', content: 'A1' }),
        },
      });
    const toolUse = tools.length > 0;
    const delta = toolUse
      ? {
          role: 'assistant',
          tool_calls: tools.map((tool, index) => ({ ...tool, index })),
        }
      : {
          role: 'assistant',
          content: `Completed ${readTurns} read turns and updated the candidate.`,
        };
    if (onRequest && requests === 2) return;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      sseChunk(delta, null) +
        sseChunk({}, toolUse ? 'tool_calls' : 'stop') +
        'data: [DONE]\n\n',
    );
  });
  server.on('connection', (socket) => {
    sockets++;
    socket.on('close', () => sockets--);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Fixture port unavailable');
  return {
    endpoint: 'http://127.0.0.1:' + address.port + '/v1',
    get requests() {
      return requests;
    },
    seenTools,
    get sockets() {
      return sockets;
    },
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}
const common = {
  seed: 11,
  maxRounds: 1,
  maxRollouts: 20,
  feedbackTasks: ['task-a'],
  selectionTasks: ['task-a'],
  scoreTable: {
    'A0|B0': { scores: { 'task-a': 0.2 } },
    'A1|B0': { scores: { 'task-a': 0.9 } },
  },
  proposals: { a: 'A1' },
};

for (const failures of [1, 2]) {
  test(`GEPA retains parent evidence and accounts for each fresh Pi proposal across ${failures} pre-commit failures and fresh Managers`, async () => {
    const previous = process.env.GEPA_LOCAL_FIXTURE_KEY;
    process.env.GEPA_LOCAL_FIXTURE_KEY = 'localhost-fixture-only';
    const model = await localModel(undefined, 0);
    let run: Awaited<ReturnType<typeof runGepa>> | undefined;
    try {
      run = await runGepa({
        ...common,
        realAgentEndpoint: model.endpoint,
        editWorkspaceFailures: failures,
        restartOnResume: true,
      });
      assert.equal(run.interruptions.length, failures);
      assert(run.interruptions.every((record) => record.status === 'failed'));
      assert.equal(run.output.completedRounds, 1);
      assert.equal(model.requests, 2 * (failures + 1));
      assert.equal(run.evaluationCalls.length, 4);
      const calls = await run.manager.facts.list('calls');
      assert.equal(
        calls.filter(
          (call) => call.bindingId === 'agent' && call.status === 'succeeded',
        ).length,
        failures + 1,
      );
      assert.equal(
        calls.filter(
          (call) =>
            call.bindingId === '_application' &&
            object(call.input).action === 'commit' &&
            call.status === 'succeeded',
        ).length,
        1,
      );
    } finally {
      if (run) {
        await run.manager.dispose();
        await rm(run.root, { recursive: true, force: true });
      }
      await model.close();
      if (previous === undefined) delete process.env.GEPA_LOCAL_FIXTURE_KEY;
      else process.env.GEPA_LOCAL_FIXTURE_KEY = previous;
    }
  });
}
test('actual Pi reads managed candidate files across multiple requests', async () => {
  const previous = process.env.GEPA_LOCAL_FIXTURE_KEY;
  process.env.GEPA_LOCAL_FIXTURE_KEY = 'localhost-fixture-only';
  const model = await localModel();
  let run: Awaited<ReturnType<typeof runGepa>> | undefined;
  try {
    run = await runGepa({ ...common, realAgentEndpoint: model.endpoint });
    const rounds = run.output.rounds as JsonObject[];
    assert.equal(run.output.completedRounds, 1);
    assert.equal(rounds[0]!.status, 'admitted');
    assert.equal(model.requests, 6);
    assert.equal(model.seenTools.size, 9);
    assert.match(model.seenTools.get('write-a') ?? '', /successfully wrote/i);
    assert.ok(
      [...model.seenTools]
        .filter(([id]) => id.startsWith('read-'))
        .every(([, value]) => value.includes('A0') && !value.includes('error')),
    );
    console.log(
      'LOCAL_PI_PROOF ' +
        JSON.stringify([
          {
            requests: model.requests,
            observedToolResults: model.seenTools.size,
            completedRounds: run.output.completedRounds,
            status: 'succeeded',
          },
        ]),
    );
  } finally {
    if (run) {
      await run.manager.dispose();
      await rm(run.root, { recursive: true, force: true });
    }
    await model.close();
    if (previous === undefined) delete process.env.GEPA_LOCAL_FIXTURE_KEY;
    else process.env.GEPA_LOCAL_FIXTURE_KEY = previous;
  }
});
test('actual public Manager cancellation terminates in-flight Pi and starts no candidate evaluation', async () => {
  const previous = process.env.GEPA_LOCAL_FIXTURE_KEY;
  process.env.GEPA_LOCAL_FIXTURE_KEY = 'localhost-fixture-only';
  const controller = new AbortController();
  let failed: JsonObject | undefined;
  const model = await localModel((count) => {
    if (count === 2)
      setTimeout(
        () => controller.abort(new Error('controlled-cancellation')),
        20,
      );
  });
  try {
    await assert.rejects(
      runGepa({
        ...common,
        realAgentEndpoint: model.endpoint,
        signal: controller.signal,
        onFailure: async (snapshot) => {
          failed = snapshot;
        },
      }),
      /controlled-cancellation|abort/i,
    );
    assert.equal(failed?.status, 'cancelled');
    assert.equal(model.requests, 2);
    console.log(
      'LOCAL_CANCEL_PROOF ' +
        JSON.stringify({ status: failed?.status, requests: model.requests }),
    );
  } finally {
    await model.close();
    if (previous === undefined) delete process.env.GEPA_LOCAL_FIXTURE_KEY;
    else process.env.GEPA_LOCAL_FIXTURE_KEY = previous;
  }
});
