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

import { watchdogAccess } from '../../src/shared/agent-delivery.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { getShellConfig } from '@earendil-works/pi-coding-agent';
import { createServer, type ServerResponse } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memoryTools } from '../../src/runtime/evolution/memory-tool-definitions.js';
import { MemoryTools } from '../../src/runtime/evolution/memory-tools.js';
import { ExperienceLibrary } from '../../src/runtime/storage/experience-library.js';
import {
  runtimeTools,
  type RuntimeTools,
} from '../../src/runtime/services/agent-execution/runtime-tools.js';
import { object } from '../../src/shared/json.js';
import type {
  AgentInput,
  AgentDeliveryOptions,
  JsonObject,
} from '../../src/contracts/index.js';
import { resolveModelConfig } from '../../src/plugins/agent-pi/service.js';
import { piDefinition } from '../../src/plugins/agent-pi/index.js';
import type { AgentPiConfig } from '../../src/plugins/agent-pi/schema.js';

import { Manager } from '../../src/runtime/manager/index.js';
import { readAgentRecords } from '../../src/runtime/storage/agent-records.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { validate } from '../../src/shared/schema.js';
import {
  mockAgentEnvironment,
  agentTaskMessage,
  capturedFile,
} from '../fixtures/agent-execution.js';

interface Reply {
  contextTokens?: number;
  status?: number;
  content?: string;
  finishReason?: string;
  read?: boolean;
  tool?: { name: string; arguments: string };
  delayMs?: number;
  stall?: boolean;
}

function respond(response: ServerResponse, reply: Reply): void {
  if (reply.status) {
    response.writeHead(reply.status, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({ error: { message: reply.content ?? 'Fixture error' } }),
    );
    return;
  }
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const chunk = (delta: object, finish_reason: string | null): string =>
    `data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
  response.end(
    chunk(
      reply.read || reply.tool
        ? {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: 'read',
                type: 'function',
                function: reply.tool ?? {
                  name: 'read',
                  arguments: '{"path":"sample"}',
                },
              },
            ],
          }
        : { role: 'assistant', content: reply.content ?? '{"ok":true}' },
      null,
    ) +
      chunk(
        {},
        reply.read || reply.tool
          ? 'tool_calls'
          : (reply.finishReason ?? 'stop'),
      ) +
      (reply.contextTokens === undefined
        ? ''
        : `data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [], usage: { prompt_tokens: reply.contextTokens, completion_tokens: 1, total_tokens: reply.contextTokens + 1 } })}\n\n`) +
      'data: [DONE]\n\n',
  );
}

async function modelFixture(
  replies: Reply[],
  settings: AgentPiConfig = {},
  inspect = false,
) {
  const requests: JsonObject[] = [];
  const controller = new AbortController();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const responseCloses: Promise<void>[] = [];
  let disconnected = 0;
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += String(chunk);
    requests.push(JSON.parse(body));
    const reply = replies[Math.min(requests.length - 1, replies.length - 1)]!;
    responseCloses.push(
      new Promise<void>((resolve) => {
        response.once('close', () => {
          disconnected++;
          resolve();
        });
      }),
    );
    if (reply.stall) return;
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!response.destroyed) respond(response, reply);
    }, reply.delayMs ?? 0);
    timers.add(timer);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('No fixture address');
  const directory = await mkdtemp(join(tmpdir(), 'rsi-agent-pi-test-'));
  const cwd = join(directory, 'workspace');
  await mkdir(cwd);
  await writeFile(
    join(cwd, 'AGENTS.md'),
    'Read the supplied evidence if needed, then return only JSON.',
  );
  await writeFile(join(cwd, 'sample'), 'authorized evidence');
  const previous = process.env.RSI_PI_TEST_KEY;
  process.env.RSI_PI_TEST_KEY = 'fixture-private-key';
  const registry = new Registry();
  const manager = new Manager({
    registry,
    rootDirectory: directory,
    directory: join(directory, 'data'),
  });
  registry.registerOperation(piDefinition);
  const config = {
    model: 'fixture',
    base_url: `http://127.0.0.1:${address.port}/v1`,
    api_key: '${RSI_PI_TEST_KEY}',
    timeoutMs: 4000,
    ...settings,
  };
  const context = manager.experimentContext('test').extend({
    callId: 'test',
    bindingId: 'agent',
    idempotencyKey: 'test',
    directory,
    signal: controller.signal,
    cleanup: new AbortController().signal,
  });
  const operation = await registry.createManagedOperation(
    piDefinition.id,
    config,
    context,
  );
  let serial = 0;
  const invoke = async (
    project: string,
    message: string,
    extra: Pick<AgentInput, 'tools' | 'capture' | 'memory'> = {},
    agentDelivery?: AgentDeliveryOptions,
    review?: RuntimeTools,
  ) => {
    const id = 'call-' + serial++;
    const scope = context.extend({
      directory: join(directory, id),
      callId: id,
      agentDelivery,
      ...(inspect ? { [watchdogAccess]: 'inspect' } : {}),
      ...(review ? { [runtimeTools]: review } : {}),
    });
    const ref = await scope.artifacts.capture(project);
    const input = join(
      directory,
      id,
      'agent-projects',
      ref.slice('artifact:'.length),
      'project',
    );
    await scope.artifacts.materialize(ref, input);
    return object(
      await operation.execute({ cwd: input, message, ...extra }, scope),
    );
  };
  return {
    requests,
    directory,
    execute: (cwd: string) => invoke(cwd, agentTaskMessage),
    controller,
    services: context,
    disconnected: () => disconnected,
    async waitForResponseClose(requestIndex: number): Promise<void> {
      const closed = responseCloses[requestIndex];
      if (!closed)
        throw new Error(`Fixture request ${requestIndex} was not received`);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          closed,
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(
              () =>
                reject(
                  new Error(`Fixture response ${requestIndex} did not close`),
                ),
              4000,
            );
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
    definition: registry.get(piDefinition.id),
    runReview: (review: RuntimeTools) =>
      invoke(
        cwd,
        agentTaskMessage,
        { tools: memoryTools('recommender') },
        undefined,
        review,
      ),
    runWithMemory: (memory: AgentInput['memory']) =>
      invoke(cwd, agentTaskMessage, { memory, tools: memoryTools('consumer') }),
    runFreeForm: (message: string, capture?: string[]) =>
      invoke(cwd, message, capture ? { capture } : {}),
    run: (agentDelivery?: AgentDeliveryOptions, tools?: AgentInput['tools']) =>
      invoke(cwd, agentTaskMessage, tools ? { tools } : {}, agentDelivery),
    async close() {
      controller.abort();
      await operation.dispose();
      await manager.dispose();
      await registry.dispose();
      for (const timer of timers) clearTimeout(timer);
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
      await rm(directory, { recursive: true, force: true });
      if (previous === undefined) delete process.env.RSI_PI_TEST_KEY;
      else process.env.RSI_PI_TEST_KEY = previous;
    },
  };
}

test('Agent uses SDK model fields and resolves environment references without persisting credentials', () => {
  const env = {
    MODEL_NAME: 'test-model',
    MODEL_ENDPOINT: 'https://model.example/v1',
    MODEL_API_KEY: 'test-credential',
    MODEL_HOST: 'model.example',
  };
  const config = {};
  const resolved = (
    raw: AgentPiConfig,
    environment: Readonly<Record<string, string | undefined>> = env,
  ) => resolveModelConfig(raw, environment);
  assert.deepEqual(resolved(config), {
    model: 'test-model',
    base_url: 'https://model.example/v1',
    api_key: 'test-credential',
  });
  assert.deepEqual(config, {});
  assert.equal(
    resolved({ model: 'explicit-model', base_url: 'https://${MODEL_HOST}/v1' })
      .model,
    'explicit-model',
  );
  assert.equal(
    resolved({ base_url: 'https://${MODEL_HOST}/v1' }).base_url,
    'https://model.example/v1',
  );
  assert.throws(() => resolved({}, {}), /MODEL_NAME/);
  assert.throws(
    () => resolved({}, { ...env, MODEL_API_KEY: '  ' }),
    /api_key.*empty/,
  );
});

test('Pi captures edits from the task workspace and preserves its final text', async () => {
  const f = await modelFixture([
    {
      tool: {
        name: 'write',
        arguments: '{"path":"candidate/sample","content":"updated evidence"}',
      },
    },
    { content: 'Updated the sample.\n' },
    { content: '' },
  ]);
  try {
    const workspace = join(f.directory, 'workspace');
    await writeFile(
      join(workspace, 'AGENTS.md'),
      'Keep other workspace files as they are.',
    );
    const message = 'Update the sample and report what changed.';
    await mkdir(join(workspace, 'candidate'));
    const result = await f.runFreeForm(message, ['candidate']);
    assert.equal(result.text, 'Updated the sample.\n');
    assert.equal(
      await capturedFile(f.services, result, 'sample'),
      'updated evidence',
    );
    assert.equal(
      await readFile(join(workspace, 'sample'), 'utf8'),
      'authorized evidence',
    );
    assert.doesNotMatch(
      JSON.stringify(f.requests[0]),
      /as your final response, without a result envelope or prose/,
    );
    const records = await readAgentRecords(
      join(f.directory, 'call-0'),
      0,
      100,
      true,
    );
    assert.deepEqual(records.submitted?.event, {
      type: 'task.submitted',
      text: message,
    });
    assert.deepEqual(await f.runFreeForm('Finish without a summary.'), {
      text: '',
    });
  } finally {
    await f.close();
  }
});

test('Pi rejects a truncated free-form reply', async (t) => {
  const f = await modelFixture(
    [
      {
        content: 'Truncated summary',
        finishReason: 'length',
        contextTokens: 10,
      },
    ],
    { maxTokens: 1 },
  );
  t.after(() => f.close());
  await assert.rejects(
    f.runFreeForm('Stop within the output limit.'),
    /Pi task did not complete.*length/,
  );
});

test('Pi uses the workspace instructions, default tools, and on-demand skill contents', async () => {
  const fixture = await modelFixture([
    {
      tool: {
        name: 'read',
        arguments: '{"path":".agents/skills/probe/SKILL.md"}',
      },
    },
    { content: '{"ok":true}' },
  ]);
  try {
    const project = join(fixture.directory, 'project');
    const skill = join(project, '.agents/skills/probe');
    await mkdir(skill, { recursive: true });
    await writeFile(join(project, 'AGENTS.md'), 'WORKSPACE_INSTRUCTIONS');
    await writeFile(
      join(skill, 'SKILL.md'),
      '---\nname: probe\ndescription: WORKSPACE_SKILL_DESCRIPTION\n---\nWORKSPACE_SKILL_BODY',
    );
    assert.deepEqual(await fixture.execute(project), { text: '{"ok":true}' });
    const records = await readAgentRecords(
      join(fixture.directory, 'call-0'),
      0,
      100,
      true,
    );
    assert.deepEqual(records.submitted?.event, {
      type: 'task.submitted',
      text: agentTaskMessage,
    });
    assert.deepEqual(records.items.at(-1)?.event, {
      type: 'run.finished',
      status: 'completed',
      nativeStatus: 'stop',
    });
    const final = records.items.find(
      (item) => item.sequence === records.finalResponses[0]?.sequence,
    )?.event;
    assert.equal(final?.type, 'message.completed');
    assert.equal(final.text, '{"ok":true}');
    assert.equal(
      records.items.filter(
        ({ event }) =>
          event.type === 'message.completed' &&
          event.messageId === final.messageId,
      ).length,
      2,
    );
    const messages = fixture.requests[0]!.messages as Array<{
      role: string;
      content: string | { type: string; text: string }[];
    }>;
    assert.deepEqual(
      messages.find((message) => message.role === 'user')?.content,
      [{ type: 'text', text: agentTaskMessage }],
    );
    const first = JSON.stringify(fixture.requests[0]);
    assert.match(first, /WORKSPACE_INSTRUCTIONS/);
    assert.match(first, /WORKSPACE_SKILL_DESCRIPTION/);
    assert.doesNotMatch(first, /WORKSPACE_SKILL_BODY/);
    const tools = fixture.requests[0]!.tools as Array<{
      function: { name: string };
    }>;
    assert.deepEqual(tools.map((tool) => tool.function.name).sort(), [
      'bash',
      'edit',
      'read',
      'write',
    ]);
    assert.match(JSON.stringify(fixture.requests[1]), /WORKSPACE_SKILL_BODY/);
  } finally {
    await fixture.close();
  }
});

test('Pi exposes only read for committed task diagnosis', async (t) => {
  const fixture = await modelFixture([{ content: 'Done' }], {}, true);
  t.after(() => fixture.close());
  await fixture.runFreeForm('Inspect the committed result.');
  assert.deepEqual(
    (fixture.requests[0]!.tools as JsonObject[]).map(
      (tool) => object(tool.function).name,
    ),
    ['read'],
  );
});

test('Pi text-only workers expose no native tools and reject Memory tools before a model request', async (t) => {
  const fixture = await modelFixture([{ content: '{"ok":true}' }], {
    textOnly: true,
  });
  t.after(() => fixture.close());
  assert.equal((await fixture.runFreeForm('Return JSON.')).text, '{"ok":true}');
  assert.deepEqual(fixture.requests[0]!.tools ?? [], []);
  await assert.rejects(
    fixture.run(undefined, memoryTools('analyzer')),
    /Text-only workers reject delegated tools/,
  );
  assert.equal(fixture.requests.length, 1);
});

test('Pi retains native tools during review and adds reference findings to the business system prompt once', async (t) => {
  const fixture = await modelFixture([
    { tool: { name: 'memory_search', arguments: '{"query":"batch"}' } },
    { content: '[]' },
    { content: 'done' },
  ]);
  t.after(() => fixture.close());
  const output = await fixture.runReview({
    handles: (name) =>
      memoryTools('recommender').some((tool) => tool.name === name),
    async execute(name, input, validate) {
      validate(input);
      assert.equal(name, 'memory_search');
      assert.deepEqual(input, { query: 'batch' });
      return [{ topic: 'concurrency limits' }];
    },
  });
  assert.deepEqual(output, { text: '[]' });
  const names = (index: number) =>
    (fixture.requests[index]!.tools as JsonObject[])
      .map((t) => object(t.function).name)
      .sort();
  assert.deepEqual(names(0), [
    'bash',
    'edit',
    'material_path',
    'memory_read',
    'memory_search',
    'read',
    'write',
  ]);
  assert.match(JSON.stringify(fixture.requests[1]), /concurrency limits/);
  await fixture.runWithMemory({
    guidance: 'Review these conditions',
    findings: [
      {
        topic: 'Batch size',
        finding: 'try a lower value',
        total: 3,
        injected: 1,
      },
    ],
  });
  const messages = fixture.requests[2]!.messages as JsonObject[];
  assert.deepEqual(messages.find((m) => m.role === 'user')?.content, [
    { type: 'text', text: agentTaskMessage },
  ]);
  const instructions = JSON.stringify(
    messages.filter((m) => m.role === 'system' || m.role === 'developer'),
  );
  assert.equal(instructions.match(/Review these conditions/g)?.length, 1);
  assert.equal(instructions.match(/try a lower value/g)?.length, 1);
  assert.deepEqual(names(2), names(0));
});

test('Pi drops a closed reader on the next request and keeps other tools', async (t) => {
  const fixture = await modelFixture([
    { tool: { name: 'memory_search', arguments: '{"query":"batch"}' } },
    { content: 'done' },
  ]);
  t.after(() => fixture.close());
  let open = true;
  await fixture.runReview({
    handles: (name) => name === 'memory_search',
    available: (name) => name !== 'memory_search' || open,
    async execute(_name, input, validate) {
      validate(input);
      open = false;
      return { stop: true };
    },
  });
  const names = fixture.requests.map((request) => {
    assert.ok(Array.isArray(request.tools));
    return request.tools.map((tool) => object(object(tool).function).name);
  });
  assert.equal(names.length, 2);
  assert.ok(names[0]?.includes('memory_search'));
  assert.ok(names[1]?.includes('memory_read'));
  assert.deepEqual(
    names[1],
    names[0]?.filter((name) => name !== 'memory_search'),
  );
});

test('Pi can page past an oversized line and a limited read in a complete Memory file', async (t) => {
  const lookup = { name: 'material_path', arguments: '' };
  const first = { name: 'read', arguments: '' };
  const page = { name: 'read', arguments: '' };
  const last = { name: 'read', arguments: '' };
  const f = await modelFixture([
    { tool: lookup },
    { tool: first },
    { tool: page },
    { tool: last },
    { content: '[]' },
  ]);
  t.after(() => f.close());
  const lib = new ExperienceLibrary(f.directory, 'fixture');
  const text =
    'oversized-'.repeat(140000) +
    '\n' +
    'match first\n'.repeat(100) +
    'match later\n'.repeat(150000) +
    'Final evidence marker';
  const ref = lib.saveMaterial({ name: 'trace', view: 'training', text });
  const review = new MemoryTools({
    role: 'recommender',
    lib,
    config: { evidenceView: 'training', maxMaterialBytes: 32768 },
  });
  review.grant({ evidence: [ref] });
  lookup.arguments = JSON.stringify({ ref });
  const result = await f.runReview({
    handles: (name) => review.handles(name),
    async execute(...args) {
      const descriptor = object(await review.execute(...args));
      first.arguments = JSON.stringify({ path: descriptor.path });
      page.arguments = JSON.stringify({
        path: descriptor.path,
        offset: 2,
        limit: 100,
      });
      last.arguments = JSON.stringify({
        path: descriptor.path,
        offset: 150101,
      });
      return descriptor;
    },
  });
  assert.deepEqual(result, { text: '[]' });
  assert.equal(f.requests.length, 5);
  const inputs = f.requests.map((request) => JSON.stringify(request));
  assert.match(inputs[1], /\.arsi-materials-/);
  assert.match(inputs[2], /exceeds/);
  assert.equal(inputs[3]!.match(/match first/g)?.length, 100);
  assert.doesNotMatch(inputs[3], /match later|Final evidence marker/);
  assert.match(inputs[4], /match later/);
  assert.match(inputs[4], /Final evidence marker/);
  for (const input of inputs) {
    assert.doesNotMatch(input, /oversized-/);
    assert.ok(Buffer.byteLength(input) < 64 * 1024);
  }
});

test('Pi direct bash uses the project cwd and host account permissions when available', async (t) => {
  if (process.platform === 'win32') {
    try {
      getShellConfig();
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !error.message.startsWith('No bash shell found.')
      )
        throw error;
      t.skip('Pi cannot discover Bash on this Windows host');
      return;
    }
  }
  const f = await modelFixture([
    {
      tool: {
        name: 'bash',
        arguments: JSON.stringify({
          command: 'pwd; cat sample; cat "$RSI_PI_TEST_SIBLING_FILE"',
        }),
      },
    },
    { content: '{"ok":true}' },
  ]);
  try {
    const sibling = join(f.directory, 'sibling.txt');
    await writeFile(sibling, 'DIRECT_HOST_READ_MARKER');
    mockAgentEnvironment(t, { RSI_PI_TEST_SIBLING_FILE: sibling });
    assert.deepEqual(await f.run(), { text: '{"ok":true}' });
    const messages = f.requests[1]!.messages as JsonObject[];
    const result = JSON.stringify(
      messages.find((message) => message.role === 'tool'),
    );
    assert.match(result, /agent-task-/);
    assert.match(result, /authorized evidence/);
    assert.match(result, /DIRECT_HOST_READ_MARKER/);
  } finally {
    await f.close();
  }
});

test('Pi applies the configured reasoning level and output token limit', async () => {
  const f = await modelFixture([{}], {
    contextWindow: 262144,
    maxTokens: 32768,
    thinkingLevel: 'low',
  });
  try {
    assert.deepEqual(await f.run(), { text: '{"ok":true}' });
    assert.equal(f.requests[0]!.reasoning_effort, 'low');
    assert.equal(
      f.requests[0]!.max_completion_tokens ?? f.requests[0]!.max_tokens,
      32768,
    );
  } finally {
    await f.close();
  }
});

test('Pi preserves every configured reasoning level including xhigh', async () => {
  for (const thinkingLevel of [
    'off',
    'minimal',
    'low',
    'medium',
    'high',
    'xhigh',
  ] as const) {
    const f = await modelFixture([{}], { thinkingLevel });
    try {
      assert.deepEqual(await f.run(), { text: '{"ok":true}' });
      assert.equal(
        f.requests[0]!.reasoning_effort,
        thinkingLevel === 'off' ? undefined : thinkingLevel,
      );
    } finally {
      await f.close();
    }
  }
});

test('Pi rejects invalid settings at creation before resolving credentials or invoking a model', async () => {
  const f = await modelFixture([{}]);
  try {
    const invalidConfigs: JsonObject[] = [
      { thinkingLevel: 'invalid' },
      { bashMode: 'invalid' },
      { modelEnv: 'OLD_MODEL' },
      { api_key: 'literal-secret' },
      { contextWindow: 0 },
      { contextWindow: 8192, maxTokens: 32768 },
      { retries: -1 },
      { retries: 11 },
      { maxTokens: 262145 },
      { retryBaseDelayMs: -1 },
      { retryBaseDelayMs: 300001 },
      { settings: { compaction: { keepRecentTokens: -1 } } },
      { settings: { compaction: { keepRecentTokens: 1.5 } } },
      {
        settings: {
          compaction: { keepRecentTokens: Number.MAX_SAFE_INTEGER + 1 },
        },
      },
      { settings: { compaction: { reserveTokens: 200 } } },
      { settings: { retries: 2 } },
    ];
    for (const invalid of invalidConfigs) {
      await assert.rejects(
        f.definition.create(invalid, f.services),
        /thinkingLevel|bashMode|contextWindow|retries|retryBaseDelayMs|maxTokens|api_key|keepRecentTokens|additional properties/,
      );
    }
    assert.equal(f.requests.length, 0);
  } finally {
    await f.close();
  }
});

test('Pi retries transient failures once when configured for one retry', async () => {
  for (const status of [408, 429, 503]) {
    const f = await modelFixture([{ status }, {}], {
      retries: 1,
      retryBaseDelayMs: 0,
    });
    try {
      assert.deepEqual(await f.run(), { text: '{"ok":true}' });
      assert.equal(f.requests.length, 2);
    } finally {
      await f.close();
    }
  }
});

test('Pi authentication failure is terminal even when provider text suggests retry', async () => {
  for (const status of [401, 403]) {
    const f = await modelFixture(
      [{ status, content: 'Rate limit; please retry your request' }],
      { retries: 2, retryBaseDelayMs: 0 },
    );
    try {
      await assert.rejects(f.run(), new RegExp(String(status)));
      assert.equal(f.requests.length, 1);
    } finally {
      await f.close();
    }
  }
});

test('Pi defaults to low reasoning and disables transport or session retries', async () => {
  const f = await modelFixture([{ status: 429 }]);
  try {
    await assert.rejects(f.run(), /429/);
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0]!.reasoning_effort, 'low');
    assert.equal(
      f.requests[0]!.max_completion_tokens ?? f.requests[0]!.max_tokens,
      undefined,
    );
  } finally {
    await f.close();
  }
});

test('Pi does not retry permanent HTTP errors containing misleading transient error text', async () => {
  for (const status of [400, 404, 422]) {
    const f = await modelFixture(
      [
        {
          status,
          content:
            'Invalid request: max_tokens must be less than 500000. Please retry.',
        },
      ],
      { retries: 1, retryBaseDelayMs: 0 },
    );
    try {
      await assert.rejects(f.run(), new RegExp(String(status)));
      assert.equal(f.requests.length, 1);
    } finally {
      await f.close();
    }
  }
});

test('Pi applies timeout independently to tool continuation requests', async () => {
  const f = await modelFixture(
    [{ read: true, delayMs: 700 }, { delayMs: 700 }],
    { timeoutMs: 1000 },
  );
  try {
    assert.deepEqual(await f.run(), { text: '{"ok":true}' });
    assert.equal(f.requests.length, 2);
    assert.match(JSON.stringify(f.requests[1]), /authorized evidence/);
  } finally {
    await f.close();
  }
});

test('Pi retry backoff does not consume the next request timeout', async () => {
  const f = await modelFixture([{ status: 503 }, {}], {
    retries: 1,
    retryBaseDelayMs: 350,
    timeoutMs: 200,
  });
  try {
    assert.deepEqual(await f.run(), { text: '{"ok":true}' });
    assert.equal(f.requests.length, 2);
  } finally {
    await f.close();
  }
});

test('Pi timeout closes a stalled request without retry and permits a fresh execution', async () => {
  const f = await modelFixture([{ stall: true }, {}], {
    retries: 2,
    retryBaseDelayMs: 0,
    timeoutMs: 200,
  });
  try {
    await assert.rejects(f.run(), /timeout|timed out|aborted/i);
    assert.equal(f.requests.length, 1);
    await f.waitForResponseClose(0);
    assert.equal(f.disconnected(), 1);
    assert.deepEqual(await f.run(), { text: '{"ok":true}' });
    assert.equal(f.requests.length, 2);
  } finally {
    await f.close();
  }
});

test('Pi validates per-request timeouts before making a request and accepts the timer maximum', async () => {
  const f = await modelFixture([{}], { timeoutMs: 2147483647 });
  try {
    for (const timeoutMs of [0, -1, 1.5, 2147483648])
      await assert.rejects(
        f.definition.create({ timeoutMs }, f.services),
        /timeoutMs/,
      );
    assert.equal(f.requests.length, 0);
    assert.deepEqual(await f.run(), { text: '{"ok":true}' });
  } finally {
    await f.close();
  }
});

test('Pi exhausts only its configured transient retries', async () => {
  const f = await modelFixture([{ status: 503 }], {
    retries: 2,
    retryBaseDelayMs: 0,
  });
  try {
    await assert.rejects(f.run(), /503/);
    assert.equal(f.requests.length, 3);
  } finally {
    await f.close();
  }
});

test('Pi cancellation during retry backoff prevents further attempts', async () => {
  const f = await modelFixture([{ status: 503 }], {
    retries: 2,
    retryBaseDelayMs: 1000,
  });
  try {
    const pending = f.run();
    void pending.catch(() => {});
    const deadline = Date.now() + 3000;
    while (!f.requests.length && Date.now() < deadline)
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    await f.waitForResponseClose(0);
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    f.controller.abort(new Error('Fixture cancelled'));
    await assert.rejects(pending, /Fixture cancelled/);
    assert.equal(f.requests.length, 1);
  } finally {
    await f.close();
  }
});

test('Pi returns prose without a format correction call', async () => {
  const f = await modelFixture([{ content: 'invalid JSON' }, {}]);
  try {
    assert.deepEqual(await f.run(), { text: 'invalid JSON' });
    assert.equal(f.requests.length, 1);
  } finally {
    await f.close();
  }
});

test('Pi compacts a completed conversation and preserves its final reply', async () => {
  const result = { ok: true, findings: 'x'.repeat(90000) };
  const f = await modelFixture([
    { read: true },
    { content: JSON.stringify(result), contextTokens: 260000 },
    { content: 'Compacted task: return the requested JSON.' },
  ]);
  try {
    assert.deepEqual(await f.execute(join(f.directory, 'workspace')), {
      text: JSON.stringify(result),
    });
    assert.equal(f.requests.length, 3);
    assert.match(
      JSON.stringify(f.requests[2]),
      /context summarization assistant/,
    );
  } finally {
    await f.close();
  }
});

test('Pi retains recent conversation within the configured compaction token target', async () => {
  const config = { settings: { compaction: { keepRecentTokens: 100000 } } };
  validate(piDefinition.configSchema, structuredClone(config));
  const result = { ok: true, findings: 'x'.repeat(90000) };
  const f = await modelFixture(
    [
      { read: true },
      { content: JSON.stringify(result), contextTokens: 260000 },
      { content: 'Unexpected compaction.' },
    ],
    config,
  );
  try {
    assert.deepEqual(await f.execute(join(f.directory, 'workspace')), {
      text: JSON.stringify(result),
    });
    assert.equal(f.requests.length, 2);
  } finally {
    await f.close();
  }
});

test('Pi cancellation interrupts a native child model request', async () => {
  const f = await modelFixture([
    {
      tool: {
        name: 'subagent',
        arguments: '{"agent":"scout","task":"Inspect"}',
      },
    },
    { stall: true },
  ]);
  try {
    await mkdir(join(f.directory, 'workspace/roles'));
    await writeFile(
      join(f.directory, 'workspace/roles/scout.md'),
      'Inspect evidence.',
    );
    const pending = f.run();
    void pending.catch(() => {});
    const deadline = Date.now() + 3000;
    while (f.requests.length < 2 && Date.now() < deadline)
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    assert.equal(f.requests.length, 2);
    f.controller.abort(new Error('Parent cancelled'));
    await assert.rejects(pending, /Parent cancelled/);
    await f.waitForResponseClose(1);
  } finally {
    await f.close();
  }
});

test('Pi records delegation and final responses for both runs', async () => {
  const f = await modelFixture([
    {
      tool: {
        name: 'subagent',
        arguments: '{"agent":"scout","task":"Inspect"}',
      },
    },
    { content: 'Observed' },
    { content: '{"ok":true}' },
  ]);
  try {
    await mkdir(join(f.directory, 'workspace/roles'));
    await writeFile(
      join(f.directory, 'workspace/roles/scout.md'),
      'Inspect evidence.',
    );
    assert.deepEqual(await f.run(), { text: '{"ok":true}' });
    const directory = join(f.directory, 'call-0');
    const records = await readAgentRecords(directory, 0, 100, true);
    const delegation = records.items.find(
      ({ runId, event }) =>
        runId === 'main' && event.type === 'subagent.activity',
    )?.event;
    assert.equal(delegation?.type, 'subagent.activity');
    const child = await readAgentRecords(
      directory,
      0,
      100,
      true,
      delegation.childRunId,
    );
    assert.equal(child.submitted?.event.type, 'task.submitted');
    assert.equal(child.submitted.event.text, 'Inspect');
    assert.equal(child.delegation?.message, 'Inspect');
    assert.deepEqual(
      child.finalResponses.map(({ runId }) => runId),
      [delegation.childRunId, 'main'],
    );
  } finally {
    await f.close();
  }
});

test('Pi returns a delegated specialist’s free text to its parent and preserves the role prompt', async () => {
  const f = await modelFixture([
    {
      tool: {
        name: 'subagent',
        arguments: '{"agent":"scout","task":"Inspect"}',
      },
    },
    { content: 'Observed' },
    { content: 'Finished the review.' },
  ]);
  try {
    const cwd = join(f.directory, 'workspace');
    await writeFile(
      join(cwd, 'AGENTS.md'),
      'Read only the supplied evidence. Explain the main task result in prose.',
    );
    await mkdir(join(cwd, 'roles'));
    await writeFile(join(cwd, 'roles/scout.md'), 'Inspect relevant evidence.');

    assert.deepEqual(await f.runFreeForm('Review the candidate.'), {
      text: 'Finished the review.',
    });
    const mainPrompt = JSON.stringify(f.requests[0]?.messages);
    const childPrompt = JSON.stringify(f.requests[1]?.messages);
    assert.doesNotMatch(mainPrompt, /Return only a JSON object/);
    assert.doesNotMatch(childPrompt, /Return only a JSON object/);
    assert.match(childPrompt, /Read only the supplied evidence/);
    assert.match(childPrompt, /Inspect relevant evidence/);
    assert.match(JSON.stringify(f.requests[2]?.messages), /Observed/);
  } finally {
    await f.close();
  }
});

test('Pi cancellation interrupts a pending compaction request', async () => {
  const replies: Reply[] = [
    { read: true },
    {
      content: JSON.stringify({ ok: true, findings: 'x'.repeat(90000) }),
      contextTokens: 260000,
    },
    { stall: true },
  ];
  const cancelled = await modelFixture(replies);
  try {
    const pending = cancelled.execute(join(cancelled.directory, 'workspace'));
    void pending.catch(() => {});
    const deadline = Date.now() + 3000;
    while (cancelled.requests.length < 3 && Date.now() < deadline)
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    assert.equal(cancelled.requests.length, 3);
    cancelled.controller.abort(new Error('Compaction cancelled'));
    await assert.rejects(pending, /Compaction cancelled/);
    await cancelled.waitForResponseClose(2);
  } finally {
    await cancelled.close();
  }
});

test('Pi registers task tools and resumes the original SDK session for a delivery supplement', async (t) => {
  const model = await modelFixture([
    { content: 'Need to finish this submission.' },
    { tool: { name: 'submit_choice', arguments: '{"choice":"invalid"}' } },
    { tool: { name: 'submit_choice', arguments: '{"choice":"A"}' } },
    { content: 'Submitted choice A.' },
  ]);
  t.after(model.close);
  const tool = {
    name: 'submit_choice',
    description: 'Record the choice.',
    inputSchema: {
      type: 'object',
      properties: { choice: { type: 'string' } },
      required: ['choice'],
    },
  };
  const result = await model.run(
    {
      validateTool(_name, input) {
        if (input.choice !== 'A') throw new Error('Unknown choice');
      },
      missingDelivery: (accepted) =>
        accepted.length ? undefined : 'Submit a choice.',
    },
    [tool],
  );
  assert.deepEqual(result, {
    text: 'Submitted choice A.',
    toolCalls: [{ name: 'submit_choice', input: { choice: 'A' } }],
  });
  assert.equal(model.requests.length, 4);
  assert.match(
    JSON.stringify(model.requests[1]?.messages),
    /Need to finish this submission/,
  );
  assert.match(JSON.stringify(model.requests[2]?.messages), /Unknown choice/);
  assert.match(JSON.stringify(model.requests[3]?.messages), /accepted/);
});

test('Pi retains config.executionTimeoutMs separately from the model request timeout', async () => {
  const f = await modelFixture([{ stall: true }], {
    executionTimeoutMs: 50,
    timeoutMs: 5000,
  });
  try {
    await assert.rejects(f.run(), /execution timed out/);
    assert.equal(f.controller.signal.aborted, false);
  } finally {
    await f.close();
  }
});

test('Pi preserves the resumed text-only answer after compacting the session history', async (t) => {
  const final = 'Complete. ' + 'x'.repeat(90_000);
  const model = await modelFixture([
    ...Array<Reply>(5).fill({ read: true }),
    { content: 'The first observation was indigo.' },
    { content: final, contextTokens: 260000 },
    { content: 'Internal compaction summary.' },
  ]);
  t.after(model.close);
  const result = await model.run({
    missingDelivery: (_calls, text) =>
      text === 'The first observation was indigo.'
        ? 'Provide the final sentence.'
        : undefined,
  });
  assert.equal(result.text, final);
  assert.match(
    JSON.stringify(model.requests.at(-1)),
    /context summarization assistant/,
  );
  assert.match(
    JSON.stringify(model.requests.at(-2)?.messages),
    /The first observation was indigo/,
  );
});

test('Pi preserves the final answer when compaction reports a permanent HTTP error', async () => {
  const final = 'x'.repeat(90000);
  const f = await modelFixture(
    [
      { read: true },
      { content: final, contextTokens: 260000 },
      { status: 401, content: 'Rate limit reached' },
    ],
    { retries: 1, retryBaseDelayMs: 0 },
  );
  try {
    assert.equal((await f.run()).text, final);
    assert.equal(f.requests.length, 3);
    assert.match(
      JSON.stringify(f.requests[2]),
      /context summarization assistant/,
    );
  } finally {
    await f.close();
  }
});
