import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { JsonObject } from '../../src/contracts/index.js';
import { createAgentCodex } from '../../src/plugins/agent-codex/service.js';
import {
  diagnosisResponseSchema,
  metricsDiagnosisSchema,
} from '../../src/plugins/shared/operator-attempt/schema.js';
import { object } from '../../src/shared/json.js';
import { validate } from '../../src/shared/schema.js';
import { agentFixture } from '../fixtures/agent-execution.js';

async function deliver(
  t: TestContext,
  inputSchema: JsonObject,
  rounds: JsonObject[][],
) {
  const sent: JsonObject[] = [];
  const replies: JsonObject[] = [];
  let launch = 0;
  const fixture = await agentFixture(async (_spec, consume) => {
    const emit = (message: JsonObject) =>
      consume(JSON.stringify(message), (reply) => sent.push(object(reply)));
    await emit({ id: 1, result: {} });
    if (process.platform === 'win32')
      await emit({ id: 4, result: { config: { windows: {} }, origins: {} } });
    await emit({ id: 2, result: { thread: { id: 't' } } });
    for (const input of rounds[launch++]!) {
      await emit({
        id: 'diagnose',
        method: 'item/tool/call',
        params: { threadId: 't', tool: 'submit_diagnosis', arguments: input },
      });
      replies.push(object(sent.at(-1)?.result));
    }
    await emit({
      method: 'turn/completed',
      params: { threadId: 't', turn: { status: 'completed' } },
    });
  });
  t.after(fixture.close);
  const agent = await createAgentCodex(
    { executable: process.execPath },
    fixture.context,
  );
  const result = await fixture.execute(
    agent,
    {
      ...fixture.request,
      tools: [
        {
          name: 'submit_diagnosis',
          description: 'Submit the diagnosis.',
          inputSchema,
        },
      ],
    },
    fixture.context.extend({
      agentDelivery: {
        missingDelivery: (calls) =>
          !calls.length && launch < rounds.length
            ? 'Call submit_diagnosis.'
            : undefined,
      },
    }),
  );
  const start = object(sent.find((m) => m.method === 'thread/start')?.params);
  assert(Array.isArray(start.dynamicTools));
  const wire = object(object(start.dynamicTools[0]).inputSchema);
  assert.equal(launch, rounds.length);
  return { wire, replies, calls: result.toolCalls };
}

test('Codex transmits both metrics diagnosis alternatives and unwraps resumed tool submissions', async (t) => {
  const hypothesis = {
    status: 'hypothesis',
    category: 'tiling',
    summary: 'Use smaller tiles',
    reasoning: 'Compare the same shape',
    rootCause: 'Tile size',
    recommendedFix: 'Measure smaller tiles',
    evidence: [{ path: 'blockCount', value: 8 }],
  };
  const noHypothesis = {
    status: 'no-new-hypothesis',
    reason: 'No new evidence',
  };
  const { wire, replies, calls } = await deliver(t, metricsDiagnosisSchema, [
    [],
    [
      noHypothesis,
      { result: [] },
      { result: hypothesis, extra: true },
      { result: hypothesis },
      { result: noHypothesis },
    ],
  ]);
  assert.deepEqual(wire.required, ['result']);
  assert.equal(wire.additionalProperties, false);
  const body = object(object(wire.properties).result);
  assert.equal(body.oneOf, undefined);
  assert(Array.isArray(body.anyOf));
  const fields = object(object(body.anyOf[0]).properties);
  assert.deepEqual(fields.status, { const: 'hypothesis', type: 'string' });
  assert.equal(object(fields.category).type, 'string');
  assert.deepEqual(
    replies.map((reply) => reply.success),
    [false, false, false, true, true],
  );
  assert.match(JSON.stringify(replies[2].contentItems), /result/);
  assert.deepEqual(
    calls,
    [hypothesis, noHypothesis].map((input) => ({
      name: 'submit_diagnosis',
      input,
    })),
  );
});

test('Codex exposes the static diagnosis directly and Runtime rejects duplicate code entries', async (t) => {
  const issue = {
    issue_type: 'core_partition',
    issue_summary: 'Idle blocks',
    problematic_code: ['line 1'],
    evidence: ['profile'],
  };
  const accepted = { issues: [issue] };
  const { wire, replies, calls } = await deliver(t, diagnosisResponseSchema, [
    [
      { issues: [{ ...issue, problematic_code: ['line 1', 'line 1'] }] },
      accepted,
    ],
  ]);
  const issues = object(object(wire.properties).issues);
  assert.equal(issues.uniqueItems, undefined);
  const fields = object(object(issues.items).properties);
  assert.equal(object(fields.problematic_code).uniqueItems, undefined);
  assert.equal(object(fields.issue_type).type, 'string');
  assert.match(JSON.stringify(replies[0].contentItems), /duplicate items/);
  assert.deepEqual(calls, [{ name: 'submit_diagnosis', input: accepted }]);
});

test('Codex preserves recursive references and annotations while Runtime enforces exclusive alternatives', async (t) => {
  const annotation = { oneOf: [1], uniqueItems: true };
  const schema: JsonObject = {
    type: 'object',
    oneOf: [
      {
        type: 'object',
        properties: { value: { $ref: '#/$defs/value' } },
        required: ['value'],
      },
      {
        type: 'object',
        properties: { child: { $ref: '#' }, leaf: { $ref: '#/oneOf/0' } },
        required: ['child', 'leaf'],
      },
    ],
    $defs: { value: { const: 'leaf', examples: [annotation] } },
  };
  const answer = { child: { value: 'leaf' }, leaf: { value: 'leaf' } };
  const both = { ...answer, value: 'leaf' };
  const { wire, replies, calls } = await deliver(t, schema, [
    [{ result: both }, { result: answer }],
  ]);
  validate(wire, { result: both });
  assert.throws(() =>
    validate(wire, { result: { ...answer, leaf: { value: 'invalid' } } }),
  );
  assert.deepEqual(object(object(wire.$defs).value).examples, [annotation]);
  assert.match(JSON.stringify(replies[0].contentItems), /exactly one schema/);
  assert.deepEqual(calls, [{ name: 'submit_diagnosis', input: answer }]);
});
