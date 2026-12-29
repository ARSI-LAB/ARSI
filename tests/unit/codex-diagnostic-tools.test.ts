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
import type { JsonObject } from '../../src/contracts/index.js';
import { createAgentCodex } from '../../src/plugins/agent-codex/service.js';
import {
  diagnosisResponseSchema,
  diagnosisToolSchema,
  metricsDiagnosisSchema,
  metricsDiagnosisToolSchema,
} from '../../src/plugins/shared/operator-attempt/schema.js';
import { object } from '../../src/shared/json.js';
import { validate } from '../../src/shared/schema.js';
import {
  agentFixture,
  mockAgentEnvironment,
} from '../fixtures/agent-execution.js';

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
  mockAgentEnvironment(t, { ARSI_CODEX_HOME: fixture.root });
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

test('Codex registers the shared metrics diagnosis schema and passes raw arguments', async (t) => {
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
  const { wire, replies, calls } = await deliver(
    t,
    metricsDiagnosisToolSchema,
    [[hypothesis, noHypothesis]],
  );
  assert.deepEqual(wire, metricsDiagnosisToolSchema);
  assert.equal(wire.oneOf, undefined);
  assert.equal(wire.anyOf, undefined);
  assert.equal(object(wire.properties).result, undefined);
  assert.equal(JSON.stringify(wire).includes('uniqueItems'), false);
  assert.deepEqual(
    replies.map((reply) => reply.success),
    [true, true],
  );
  assert.deepEqual(
    calls,
    [hypothesis, noHypothesis].map((input) => ({
      name: 'submit_diagnosis',
      input,
    })),
  );
  validate(metricsDiagnosisSchema, hypothesis);
  validate(metricsDiagnosisSchema, noHypothesis);
  assert.throws(() =>
    validate(metricsDiagnosisSchema, { status: 'hypothesis' }),
  );
  assert.throws(() =>
    validate(metricsDiagnosisSchema, { ...hypothesis, extra: true }),
  );
});

test('Codex registers the shared static diagnosis schema while Runtime rejects duplicate entries', async (t) => {
  const issue = {
    issue_type: 'core_partition',
    issue_summary: 'Idle blocks',
    problematic_code: ['line 1'],
    evidence: ['profile'],
  };
  const accepted = {
    issues: [
      issue,
      ...[
        'work_decomposition',
        'dma_batching',
        'ub_staging',
        'pipeline_depth',
      ].map((issue_type) => ({ ...issue, issue_type })),
    ],
  };
  const { wire, replies, calls } = await deliver(t, diagnosisToolSchema, [
    [accepted],
  ]);
  assert.deepEqual(wire, diagnosisToolSchema);
  const issues = object(object(wire.properties).issues);
  assert.equal(issues.uniqueItems, undefined);
  const fields = object(object(issues.items).properties);
  assert.equal(object(fields.problematic_code).uniqueItems, undefined);
  assert.equal(object(fields.issue_type).type, 'string');
  assert.deepEqual(
    replies.map((reply) => reply.success),
    [true],
  );
  assert.deepEqual(calls, [{ name: 'submit_diagnosis', input: accepted }]);
  validate(diagnosisResponseSchema, accepted);
  assert.throws(
    () =>
      validate(diagnosisResponseSchema, {
        issues: [{ ...issue, problematic_code: ['line 1', 'line 1'] }],
      }),
    /duplicate/i,
  );
});
