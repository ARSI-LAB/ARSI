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

import { readAgentRecords } from '../../src/runtime/storage/agent-records.js';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RuntimeContext } from '../../src/contracts/index.js';
import { piDefinition } from '../../src/plugins/agent-pi/index.js';
import { object, string } from '../../src/shared/json.js';
import { FileArtifacts } from '../../src/runtime/storage/index.js';
import { managerFixture } from '../helpers/manager-fixture.js';
import { requestOperatorAgent } from '../../src/plugins/shared/operator-attempt/agent.js';

async function projectContext(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'rsi-operator-stage-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return new RuntimeContext().extend({
    directory,
    artifacts: new FileArtifacts(join(directory, 'artifacts')),
  });
}

test('operator stages derive separate scopes, preserve cancellation and reject an existing scope', async (t) => {
  const scopes: string[] = [];
  const context = (await projectContext(t)).extend({
    experimentId: 'experiment',
    callId: 'parent',
    signal: new AbortController().signal,
    async invokeAgent(this: RuntimeContext, binding, request) {
      assert.equal(binding, 'agent');
      assert.ok(typeof request.cwd === 'string');
      if (scopes.length) {
        assert.equal(request.tools, undefined);
        assert.deepEqual(request.capture, ['candidate']);
        assert.equal(
          await readFile(join(request.cwd, 'candidate/kernels/add.py'), 'utf8'),
          'authorized source',
        );
      } else {
        assert.equal(request.tools?.[0]?.name, 'submit_diagnosis');
        assert.equal(request.capture, undefined);
      }
      assert.equal(
        await readFile(
          join(request.cwd, 'context/sources/kernels/add.py'),
          'utf8',
        ),
        'authorized source',
      );
      assert.deepEqual(
        JSON.parse(
          await readFile(join(request.cwd, 'context/input.json'), 'utf8'),
        ),
        {
          hardwareContext: 'authorized hardware context',
          sourcePath: 'kernels/add.py',
          sourceFiles: ['kernels/add.py'],
          editablePaths: ['kernels/add.py'],
        },
      );
      assert.match(
        await readFile(join(request.cwd, 'AGENTS.md'), 'utf8'),
        /context\/input\.json/,
      );
      assert.equal(this.scope?.signal, this.signal);
      const id = this.scope!.id;
      scopes.push(id);
      return { text: 'Source reviewed.' };
    },
  });
  const request = {
    goal: 'Test',
    taskMessage: { fallback: 'Test', stage: { name: 'test', variables: {} } },
    prompt: 'test',
    sourcePath: 'kernels/add.py',
    sourceFiles: ['kernels/add.py'],
    editablePaths: ['kernels/add.py'],
    files: { 'context/sources/kernels/add.py': 'authorized source' },
    input: { hardwareContext: 'authorized hardware context' },
  };
  await requestOperatorAgent('diagnose', 'agent', request, context, undefined, [
    {
      name: 'submit_diagnosis',
      description: 'Record a diagnosis',
      inputSchema: { type: 'object' },
    },
  ]);
  const artifactRef = await context.artifacts.putJson({
    kind: 'file-tree',
    files: [
      {
        path: 'kernels/add.py',
        mode: 0o644,
        base64: Buffer.from('authorized source').toString('base64'),
      },
    ],
  });
  const edit = { ...request, candidateArtifactRef: artifactRef };
  await requestOperatorAgent('generate', 'agent', edit, context);
  assert.notEqual(scopes[0], scopes[1]);
  await assert.rejects(
    requestOperatorAgent(
      'generate',
      'agent',
      edit,
      context.extend({
        scope: {
          id: 'outer',
          signal: context.signal,
          limits: { evidenceBytes: 100 },
        },
      }),
    ),
    /scope/i,
  );
});

test('operator profile snapshots remain readable in chunks by the Agent read tool', async (t) => {
  const metrics = Object.fromEntries(
    Array.from({ length: 1500 }, (_, index) => [
      String(index) + '核/vector~0',
      { 'aiv_gm_to_ub_bw(GB/s)': 32.414, aiv_vec_ratio: 0.955 },
    ]),
  );
  const input = { profile: { kernels: [{ metrics }] } };
  const context = (await projectContext(t)).extend({
    experimentId: 'large-profile',
    callId: 'diagnose-metrics',
    signal: new AbortController().signal,
    async invokeAgent(_binding, request) {
      assert.equal(
        request.message,
        'Diagnose round 2 in context/sources/input.py.\nOpen context/input.json.\n',
      );
      const text = await readFile(
        join(request.cwd, 'context/input.json'),
        'utf8',
      );
      assert.ok(Buffer.byteLength(text) > 50 * 1024);
      // Pi's read tool cannot return a single line exceeding its 50 KiB window.
      assert.ok(
        text.split('\n').every((line) => Buffer.byteLength(line) < 50 * 1024),
      );
      assert.deepEqual(object(JSON.parse(text)).profile, input.profile);
      return { text: 'Source reviewed.' };
    },
  });
  const template = join(context.directory, 'diagnose.md');
  await writeFile(
    template,
    'Diagnose round {{round}} in {{sourcePath}}.\nOpen {{inputPath}}.\n',
  );
  await requestOperatorAgent(
    'diagnose-metrics',
    'agent',
    {
      goal: 'Read the measured profile',
      taskMessage: {
        fallback: 'Read the measured profile',
        templates: { 'diagnose-metrics': template },
        stage: { name: 'diagnose-metrics', variables: { round: 2 } },
      },
      prompt: 'Return the measured bottleneck',
      input,
      sourcePath: 'input.py',
      sourceFiles: ['input.py'],
      editablePaths: ['input.py'],
      files: {},
    },
    context,
  );
});

test('operator stages forward authorized snapshots above 2 MiB without an implicit evidence cap', async (t) => {
  const source = 'x'.repeat(2 * 1024 * 1024 + 1);
  const context = (await projectContext(t)).extend({
    experimentId: 'large-snapshot',
    callId: 'generate',
    signal: new AbortController().signal,
    async invokeAgent(this: RuntimeContext, _binding, request) {
      assert.equal(
        await readFile(
          join(request.cwd, 'context/sources/kernels/add.py'),
          'utf8',
        ),
        source,
      );
      assert.equal(this.scope?.limits.evidenceBytes, undefined);
      return { text: 'Source reviewed.' };
    },
  });
  assert.deepEqual(
    await requestOperatorAgent(
      'generate',
      'agent',
      {
        goal: 'Inspect the complete authorized source',
        taskMessage: {
          fallback: 'Inspect the complete authorized source',
          stage: { name: 'test', variables: {} },
        },
        prompt: 'Review the source',
        sourcePath: 'kernels/add.py',
        sourceFiles: ['kernels/add.py'],
        editablePaths: ['kernels/add.py'],
        files: { 'context/sources/kernels/add.py': source },
        input: {},
      },
      context,
    ),
    { text: 'Source reviewed.' },
  );
});

test('operator stage timeout can be disabled while parent cancellation still propagates', async (t) => {
  const parent = new AbortController();
  const cancelled = new Error('Explicit parent cancellation');
  const context = (await projectContext(t)).extend({
    experimentId: 'no-local-deadline',
    callId: 'generate',
    signal: parent.signal,
    async invokeAgent(this: RuntimeContext) {
      assert.equal(this.scope?.limits.elapsedWallMs, undefined);
      return new Promise<never>((_resolve, reject) => {
        this.signal.addEventListener(
          'abort',
          () => reject(this.signal.reason),
          {
            once: true,
          },
        );
      });
    },
  });
  const pending = requestOperatorAgent(
    'generate',
    'agent',
    {
      goal: 'Test cancellation',
      taskMessage: {
        fallback: 'Test cancellation',
        stage: { name: 'test', variables: {} },
      },
      prompt: 'Review the source',
      input: {},
      sourcePath: 'kernels/add.py',
      sourceFiles: ['kernels/add.py'],
      editablePaths: ['kernels/add.py'],
      files: {},
    },
    context,
    0,
  );
  parent.abort(cancelled);
  await assert.rejects(pending, (error) => error === cancelled);
});

type Reply = { read: true } | { delegate: true } | { result: string };

async function modelFixture(replies: Reply[]) {
  let requests = 0;
  const server = createServer(async (request, response) => {
    for await (const _chunk of request) {
      // Drain the local model request without retaining its prompt.
    }
    const reply = replies[requests++];
    if (!reply) {
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({ error: { message: 'Unexpected model call' } }),
      );
      return;
    }
    const tool = 'read' in reply || 'delegate' in reply;
    const delta = tool
      ? {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: `tool-${requests}`,
              type: 'function',
              function:
                'read' in reply
                  ? {
                      name: 'read',
                      arguments: JSON.stringify({
                        path: 'context/sources/kernels/add.py',
                      }),
                    }
                  : {
                      name: 'subagent',
                      arguments: JSON.stringify({
                        agent: 'operator-reviewer',
                        task: 'Review the authorized source',
                      }),
                    },
            },
          ],
        }
      : { role: 'assistant', content: reply.result };
    const chunk = (value: object, reason: string | null): string =>
      `data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta: value, finish_reason: reason }] })}\n\n`;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(
      chunk(delta, null) +
        chunk({}, tool ? 'tool_calls' : 'stop') +
        'data: [DONE]\n\n',
    );
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const previous = process.env.RSI_OPERATOR_BUDGET_KEY;
  process.env.RSI_OPERATOR_BUDGET_KEY = 'local-fixture-key';
  const closeServer = async (): Promise<void> => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    if (previous === undefined) delete process.env.RSI_OPERATOR_BUDGET_KEY;
    else process.env.RSI_OPERATOR_BUDGET_KEY = previous;
  };
  let manager: Awaited<ReturnType<typeof managerFixture>>;
  try {
    manager = await managerFixture(
      (context) =>
        requestOperatorAgent(
          'generate',
          'agent',
          {
            goal: 'Review and propose a valid edit',
            taskMessage: {
              fallback: 'Review and propose a valid edit',
              stage: { name: 'test', variables: {} },
            },
            prompt: 'Inspect authorized evidence and report your conclusion.',
            sourcePath: 'kernels/add.py',
            sourceFiles: ['kernels/add.py'],
            editablePaths: ['kernels/add.py'],
            files: { 'context/sources/kernels/add.py': 'authorized source' },
            input: {},
          },
          context,
          30000,
        ),
      {
        budget: { elapsedWallMs: 30000 },
        plugins: [piDefinition],
        bindings: {
          agent: {
            plugin: 'agent.pi',
            config: {
              model: 'fixture',
              base_url: `http://127.0.0.1:${address.port}/v1`,
              api_key: '${RSI_OPERATOR_BUDGET_KEY}',
            },
          },
        },
      },
    );
  } catch (error) {
    await closeServer();
    throw error;
  }
  return {
    ...manager,
    requestCount: () => requests,
    async close() {
      try {
        await manager.dispose();
      } finally {
        await closeServer();
      }
    },
  };
}

test('operator stage completes tool continuations and delegated review beyond 24 model calls', async (t) => {
  const fixture = await modelFixture([
    { delegate: true },
    ...Array.from({ length: 24 }, (): Reply => ({ read: true })),
    { result: 'Reviewed source.' },
    { result: 'Source reviewed.' },
  ]);
  t.after(() => fixture.close());
  const result = await fixture.run();
  assert.equal(result.status, 'succeeded');
  assert.equal(object(result.output).text, 'Source reviewed.');
  assert.equal(fixture.requestCount(), 27);
  const budget = await fixture.manager.facts.read('budgets', 'test');
  const scopes = object(budget.scopes);
  assert.equal(Object.keys(scopes).length, 1);
  assert.equal(object(Object.values(scopes)[0]).operations, 1);
  const calls = (await fixture.manager.facts.list('calls')).filter(
    (call) => call.bindingId === 'agent',
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.status, 'succeeded');
  const records = await readAgentRecords(
    join(
      fixture.manager.directory,
      'experiments',
      'test',
      'traces',
      string(calls[0]!.callId),
    ),
    0,
    1000,
    true,
  );
  assert(
    records.items.some(
      (item) =>
        item.runId !== 'main' &&
        item.event?.type === 'run.started' &&
        item.event.parentRunId === 'main',
    ),
  );
  assert(
    records.items.some(
      (item) =>
        item.runId !== 'main' &&
        item.event?.type === 'task.submitted' &&
        item.event.text === 'Review the authorized source',
    ),
  );
});

test('operator model stage bounds all calls with one propagated timeout without cancelling its parent', async (t) => {
  const parent = new AbortController();
  const deadline = new AbortController();
  const expired = new DOMException('Stage deadline reached', 'TimeoutError');
  const timeout = t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
  let observed: unknown;
  const context = (await projectContext(t)).extend({
    experimentId: 'bounded-experiment',
    callId: 'bounded-call',
    signal: parent.signal,
    async invokeAgent(this: RuntimeContext) {
      assert.equal(this.scope?.limits.elapsedWallMs, 250);
      assert.equal(this.scope.signal, this.signal);
      // Project preparation also consumes the stage budget. Expire it during the call.
      deadline.abort(expired);
      observed = this.signal.reason;
      this.signal.throwIfAborted();
      return { text: 'Unexpected completion' };
    },
  });
  const pending = requestOperatorAgent(
    'generate',
    'agent',
    {
      goal: 'Bounded request',
      taskMessage: {
        fallback: 'Bounded request',
        stage: { name: 'test', variables: {} },
      },
      prompt: 'Review the source',
      sourcePath: 'kernels/add.py',
      sourceFiles: ['kernels/add.py'],
      editablePaths: ['kernels/add.py'],
      files: {},
      input: {},
    },
    context,
    250,
  );
  await assert.rejects(pending, (error) => error === expired);
  assert.deepEqual(
    timeout.mock.calls.map((call) => call.arguments),
    [[250]],
  );
  assert.equal(observed, expired);
  assert.equal(parent.signal.aborted, false);
});
