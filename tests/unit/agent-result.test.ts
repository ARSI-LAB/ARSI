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

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type {
  AgentInput,
  AgentOutput,
  JsonObject,
  Operation,
  RuntimeContext,
} from '../../src/contracts/index.js';
import { agentContract } from '../../src/contracts/plugin-types/agent.js';
import { AgentSessionUnavailableError } from '../../src/contracts/runtime/errors.js';
import {
  invokeAgentWithResult,
  type AgentResultSpec,
} from '../../src/shared/agent-result.js';
import { shouldRetainAgentSession } from '../../src/plugins/shared/native-agent/session.js';
import { object, string, strings } from '../../src/shared/json.js';
import { parseConfig } from '../../src/shared/schema.js';
import { agentFixture } from '../helpers/agent-delivery.js';

const message = 'Review the candidates.';
const result = { value: 'chosen', ids: ['one', 'two'] };
const spec: AgentResultSpec<string> = {
  description: 'Submit a choice.',
  inputSchema: {
    type: 'object',
    properties: {
      value: { type: 'string' },
      ids: { type: 'array', items: { type: 'string' } },
    },
    required: ['value', 'ids'],
    additionalProperties: false,
  },
  parse(input) {
    if (!strings(input.ids).length) throw new Error('No candidates');
    return string(input.value);
  },
};

async function fixture(t: TestContext, execute: Operation['execute']) {
  const { context, directory, execute: deliver } = await agentFixture(t);
  const invokeAgent: RuntimeContext['invokeAgent'] = async function (
    ref,
    request,
    options,
  ) {
    assert.equal(ref, 'custom');
    const output = await deliver(
      { execute, async dispose() {} },
      request,
      this.extend({ agentDelivery: options }),
    );
    return parseConfig<AgentOutput>(agentContract.output_schema, output);
  };
  const scope = context.extend({ invokeAgent });
  const request: AgentInput = { message, cwd: directory };
  return {
    scope,
    request,
    invoke: (options: Partial<AgentResultSpec<string>> = {}) =>
      invokeAgentWithResult(scope, 'custom', request, { ...spec, ...options }),
  };
}

test('structured delivery preserves the request, checks live state once and accepts only the first valid result', async (t) => {
  let launches = 0;
  const checks: string[] = [];
  const other = {
    name: 'record',
    description: 'Record a note.',
    inputSchema: { type: 'object' },
  };
  const { invoke, request, scope } = await fixture(t, async (raw, ctx) => {
    launches++;
    assert.equal(object(raw).message, message);
    assert.deepEqual(object(raw).tools, [
      other,
      {
        name: 'submit_result',
        description: spec.description,
        inputSchema: spec.inputSchema,
      },
    ]);
    await ctx.callAgentTool('record', { note: 'before' });
    const submit = (input: JsonObject) =>
      ctx.callAgentTool('submit_result', input);
    await assert.rejects(submit({ value: 7 }), /submit_result/);
    await assert.rejects(submit({ ...result, ids: [] }), /No candidates/);
    await assert.rejects(
      submit({ ...result, value: 'invalid' }),
      /Unknown choice/,
    );
    const first = submit(result);
    const note = ctx.callAgentTool('record', { note: 'after' });
    const repeat = submit({ ids: result.ids, value: result.value });
    assert.deepEqual(await first, { accepted: true });
    assert.deepEqual(await note, { accepted: true });
    assert.deepEqual(await repeat, { accepted: true });
    await assert.rejects(
      submit({ ...result, ids: ['two', 'one'] }),
      /already accepted/,
    );
    await assert.rejects(
      submit({ ...result, value: 'new' }),
      /already accepted/,
    );
    return { text: 'An unrelated answer.' };
  });
  const tools = [other];
  request.tools = tools;
  const value = await invoke({
    async validateResult(choice, signal) {
      signal.throwIfAborted();
      checks.push(choice);
      if (choice !== 'chosen') throw new Error('Unknown choice');
    },
  });
  assert.equal(value, 'chosen');
  assert.deepEqual(checks, ['invalid', 'chosen']);
  assert.equal(launches, 1);
  const journal = await scope.facts.read('agent-delivery', scope.callId);
  assert.deepEqual(object(journal.result).toolCalls, [
    { name: 'record', input: { note: 'before' } },
    { name: 'submit_result', input: result },
    { name: 'record', input: { note: 'after' } },
  ]);
  assert.deepEqual(tools, [other]);
  assert.equal(request.tools, tools);
  assert.equal(request.message, message);
});

test('tool name collisions and invalid limits fail before launching', async (t) => {
  const { invoke, request, scope } = await fixture(t, async () =>
    assert.fail('must not launch'),
  );
  for (const maxSupplements of [-1, 1.5, 4, NaN, Infinity]) {
    await assert.rejects(invoke({ maxSupplements }), /maxSupplements/);
  }
  await assert.rejects(
    invokeAgentWithResult(
      scope,
      'custom',
      {
        ...request,
        tools: [
          {
            name: 'submit_result',
            description: 'Taken',
            inputSchema: { type: 'object' },
          },
        ],
      },
      spec,
    ),
    /Duplicate Agent tool submit_result/,
  );
});

for (const cap of [0, 1, 3, undefined]) {
  test(`delivery bound ${cap ?? 'default'} applies even to valid JSON text and survives recovery`, async (t) => {
    const limit = cap ?? 3;
    let launches = 0;
    const { invoke } = await fixture(t, async (raw) => {
      if (launches) {
        const prompt = string(object(raw).message);
        assert.ok(
          prompt.includes(`Delivery supplement ${launches} of ${limit}`),
        );
        assert.match(prompt, /Do not repeat confirmed changes/);
      }
      launches++;
      return {
        text: JSON.stringify(result),
        toolCalls: [{ name: 'submit_result', input: result }],
      };
    });
    const error = new RegExp(`after ${limit} supplements?.*submit_result`);
    await assert.rejects(invoke({ maxSupplements: cap }), error);
    await assert.rejects(invoke({ maxSupplements: 3 }), error);
    assert.equal(launches, limit + 1);
  });
}

test('session expiry uses the same supplement and confirmed results survive an interrupted reply and sealed replay', async (t) => {
  let launches = 0,
    checks = 0,
    parses = 0;
  const { invoke } = await fixture(t, async (raw, ctx) => {
    const { message: prompt, sessionId } = object(raw);
    launches++;
    if (launches === 1) return { text: 'in progress', sessionId: 'old' };
    assert.match(string(prompt), /Delivery supplement 1 of 1/);
    if (launches === 2) {
      assert.equal(sessionId, 'old');
      throw new AgentSessionUnavailableError('expired');
    }
    assert.equal(sessionId, undefined);
    assert.ok(string(prompt).startsWith(message));
    await ctx.callAgentTool('submit_result', result);
    throw new Error('interrupted after submission');
  });
  const options = {
    parse(input: JsonObject) {
      parses++;
      return spec.parse(input);
    },
    validateResult() {
      checks++;
    },
  };
  await assert.rejects(
    invoke({ ...options, maxSupplements: 1 }),
    /interrupted after submission/,
  );
  assert.equal(await invoke({ ...options, maxSupplements: 0 }), result.value);
  assert.equal(await invoke(options), result.value);
  assert.deepEqual(
    { launches, checks, parses },
    { launches: 3, checks: 1, parses: 3 },
  );
});

test('a replay extracts a typed result from confirmed calls without a live validator or text fallback', async (t) => {
  const { scope, request } = await fixture(t, async () =>
    assert.fail('must not launch'),
  );
  const replay = (output: AgentOutput) =>
    invokeAgentWithResult(
      scope.extend({
        async invokeAgent() {
          return output;
        },
      }),
      'custom',
      request,
      {
        ...spec,
        validateResult() {
          assert.fail('must not validate state on replay');
        },
      },
    );
  assert.equal(
    await replay({
      text: '',
      toolCalls: [{ name: 'submit_result', input: result }],
    }),
    'chosen',
  );
  await assert.rejects(
    replay({ text: JSON.stringify(result) }),
    /Missing confirmed/,
  );
  await assert.rejects(
    replay({
      text: '',
      toolCalls: [{ name: 'submit_result', input: { ...result, ids: [] } }],
    }),
    /No candidates/,
  );
});

for (const persisted of [false, true]) {
  test(
    'a failed confirmation write preserves the ' +
      (persisted ? 'durable result' : 'unconfirmed execution'),
    async (t) => {
      let launches = 0;
      const { invoke, scope } = await fixture(t, async (_raw, ctx) => {
        launches++;
        // Simulate a backend that treats a failed tool response as recoverable.
        await assert.rejects(
          ctx.callAgentTool('submit_result', result),
          /storage interrupted/,
        );
        return { text: 'No confirmation.' };
      });
      const write = scope.facts.write.bind(scope.facts);
      scope.facts.write = async (kind, key, value) => {
        if (kind === 'agent-delivery' && value.phase === 'returned') {
          scope.facts.write = write;
          if (persisted) await write(kind, key, value);
          throw new Error('storage interrupted');
        }
        await write(kind, key, value);
      };
      await assert.rejects(invoke(), /storage interrupted/);
      if (persisted) assert.equal(await invoke(), result.value);
      else await assert.rejects(invoke(), { status: 'unknown' });
      assert.equal(launches, 1);
    },
  );
}

test('a confirmed result also survives interruption when the task captures a directory', async (t) => {
  let launches = 0;
  const { request, invoke, scope } = await fixture(t, async (_raw, ctx) => {
    launches++;
    assert.equal(shouldRetainAgentSession(request, ctx), false);
    await ctx.callAgentTool('submit_result', result);
    throw new Error('lost reply');
  });
  request.capture = ['candidate'];
  await assert.rejects(invoke({ maxSupplements: 0 }), /lost reply/);
  assert.equal(await invoke({ maxSupplements: 0 }), result.value);
  const journal = await scope.facts.read('agent-delivery', scope.callId);
  assert.equal(journal.phase, 'sealed');
  assert.ok(journal.snapshot);
  assert.equal(launches, 1);
});
