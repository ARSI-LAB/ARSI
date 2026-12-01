import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AgentOutputError,
  OperationRejectedError,
  type JsonObject,
} from '../../src/contracts/index.js';
import { readAgentRecords } from '../../src/runtime/storage/agent-records.js';
import { normalizeAgentOutput } from '../../src/runtime/services/agent-execution/output-normalization.js';
import { agentFixture } from '../fixtures/agent-execution.js';

const proposalSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['proposals'],
  properties: {
    proposals: {
      type: 'array',
      minItems: 1,
      maxItems: 1,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['reason', 'edits'],
        properties: {
          reason: { type: 'string' },
          edits: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['path', 'content'],
              properties: {
                path: { type: 'string' },
                content: { type: 'string' },
              },
            },
          },
        },
      },
    },
  },
};

test('wraps an unambiguous single proposal while preserving its plan', () => {
  const plan = {
    reason: 'Try a larger batch',
    edits: [{ path: 'tuning.json', content: '{"max_num_seqs":128}' }],
  };
  const normalized = normalizeAgentOutput(plan, proposalSchema);

  assert.deepEqual(normalized.output, { proposals: [plan] });
  assert.equal(normalized.normalization?.rule, 'wrap-single-proposal');
  assert.deepEqual(normalized.normalization?.sourceKeys, ['edits', 'reason']);
  assert.match(normalized.normalization?.sourceDigest ?? '', /^[a-f0-9]{64}$/u);
});

test('does not guess a proposal shape when edits are incomplete', () => {
  const invalid = {
    reason: 'Incomplete edit',
    edits: [{ path: 'tuning.json' }],
  };
  const normalized = normalizeAgentOutput(invalid, proposalSchema);

  assert.deepEqual(normalized.output, invalid);
  assert.equal(normalized.normalization, undefined);
});

test('requires the exact plan shape and never fills required defaults', () => {
  for (const value of [
    { edits: [] },
    { reason: 'Extra field', edits: [], status: 'ok' },
  ]) {
    const normalized = normalizeAgentOutput(value, proposalSchema);
    assert.deepEqual(normalized.output, value);
    assert.equal(normalized.normalization, undefined);
  }

  const withDefault = structuredClone(proposalSchema);
  const item = withDefault.properties.proposals.items as JsonObject;
  const properties = item.properties as JsonObject;
  properties.source = {
    type: 'string',
    default: 'agent',
  };
  (item.required as string[]).push('source');
  const plan = { reason: 'Missing defaulted source', edits: [] };
  const normalized = normalizeAgentOutput(plan, withDefault);
  assert.deepEqual(normalized.output, plan);
  assert.equal(normalized.normalization, undefined);
});

test('managed Agent records normalization and returns the validated proposal batch', async (t) => {
  const f = await agentFixture();
  t.after(() => f.close());
  const result = await f.execute(
    {
      async execute() {
        return {
          reason: 'Recovered proposal',
          edits: [{ path: 'tuning.json', content: '{}' }],
        };
      },
      async dispose() {},
    },
    { ...f.request, outputSchema: proposalSchema },
  );

  assert.deepEqual(result, {
    proposals: [
      {
        reason: 'Recovered proposal',
        edits: [{ path: 'tuning.json', content: '{}' }],
      },
    ],
  });
  const records = await readAgentRecords(f.context.directory, 0, 100, true);
  const normalized = records.items.find(
    (record) => record.type === 'output.normalized',
  );
  assert.ok(normalized);
  assert.equal(normalized.event.type, 'output.normalized');
  assert.equal(normalized.event.rule, 'wrap-single-proposal');
});

test('managed Agent records the rejected response keys and digest', async (t) => {
  const f = await agentFixture();
  t.after(() => f.close());

  await assert.rejects(
    f.execute(
      {
        async execute() {
          return { reason: 'Missing proposals', edits: 'not-an-array' };
        },
        async dispose() {},
      },
      { ...f.request, outputSchema: proposalSchema },
    ),
    /Agent output:/,
  );

  const records = await readAgentRecords(f.context.directory, 0, 100, true);
  const rejected = records.items.find(
    (record) => record.type === 'output.rejected',
  );
  assert.ok(rejected);
  assert.equal(rejected.event.type, 'output.rejected');
  assert.deepEqual(rejected.event.sourceKeys, ['edits', 'reason']);
  assert.match(rejected.event.sourceDigest ?? '', /^[a-f0-9]{64}$/u);
});

test('managed Agent records and normalizes output errors raised by adapters', async (t) => {
  const f = await agentFixture();
  t.after(() => f.close());

  await assert.rejects(
    f.execute({
      async execute() {
        throw Object.assign(
          new Error('Agent final response must be a JSON object'),
          {
            name: 'AgentOutputError',
            sourceKeys: [],
            sourceDigest: 'adapter-digest',
          },
        );
      },
      async dispose() {},
    }),
    (error: unknown) => {
      assert.ok(error instanceof AgentOutputError);
      assert.ok(error instanceof OperationRejectedError);
      return true;
    },
  );

  const records = await readAgentRecords(f.context.directory, 0, 100, true);
  const rejected = records.items.find(
    (record) => record.type === 'output.rejected',
  );
  assert.ok(rejected);
  if (rejected.event.type !== 'output.rejected') assert.fail('wrong event');
  assert.deepEqual(rejected.event.sourceKeys, []);
  assert.equal(rejected.event.sourceDigest, 'adapter-digest');
});
