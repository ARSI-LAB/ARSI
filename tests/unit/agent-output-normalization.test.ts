import assert from 'node:assert/strict';
import test from 'node:test';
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
