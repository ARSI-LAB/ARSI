import assert from 'node:assert/strict';
import test from 'node:test';
import { AgentOutputError } from '../../src/contracts/runtime/errors.js';
import { parseAgentResult } from '../../src/plugins/shared/native-agent/result.js';

const proposal = {
  reason: 'Increase speculative depth',
  edits: [
    {
      path: 'tuning.json',
      content:
        '{"speculative_config":{"method":"qwen3_5_mtp","num_speculative_tokens":5}}',
    },
  ],
};

test('extracts one object from prose before and after the final JSON', () => {
  const text = `All edits are verified. Emitting the final JSON payload.

${JSON.stringify(proposal, null, 2)}

The response is complete.`;
  assert.deepEqual(parseAgentResult(text), proposal);
});

test('extracts an embedded fenced JSON object from a progress message', () => {
  const text = `Preparing the final payload.

\`\`\`json
${JSON.stringify(proposal)}
\`\`\`

Finished.`;
  assert.deepEqual(parseAgentResult(text), proposal);
});

test('ignores braces inside JSON string values', () => {
  const value = {
    reason: 'Keep literal { and } text',
    edits: [{ path: 'note.md', content: '{"nested":true}' }],
  };
  assert.deepEqual(
    parseAgentResult(`Payload follows.\n${JSON.stringify(value)}`),
    value,
  );
});

test('rejects multiple complete objects instead of guessing which is final', () => {
  const text = `${JSON.stringify(proposal)}\n${JSON.stringify({ status: 'old' })}`;
  assert.throws(() => parseAgentResult(text), AgentOutputError);
});

test('still rejects an unparseable prose-only final response', () => {
  assert.throws(
    () => parseAgentResult('All edits are verified, but no JSON was emitted.'),
    /Agent final response must be a JSON object/u,
  );
});
