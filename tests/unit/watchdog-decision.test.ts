import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDecision } from '../../src/plugins/watchdog-agent/schema.js';

const report = {
  decision: 'retry',
  reason: 'The worker accepted {input} before the timeout.',
  actions: [],
  evidence: ['worker.log'],
};
const json = JSON.stringify(report);

test('Watchdog reads a single final JSON decision from native Agent replies', () => {
  for (const reply of [
    json,
    '```json\n' + json + '\n```',
    'Updated `settings/recipe.yaml`.\r\n\r\n  ```JSON\r\n' +
      json +
      '\r\n  ```  ',
    '```\n' + JSON.stringify(report, null, 2) + '\n```',
  ])
    assert.deepEqual(parseDecision(reply), report);
});

test('Watchdog rejects ambiguous, incomplete and invalid recovery decisions', () => {
  const fence = '```json\n' + json + '\n```';
  for (const reply of [
    fence + '\n' + fence,
    json + '\n' + fence,
    fence + '\nDisregard that decision.',
    '```json\n' + json,
    '```js\n' + json + '\n```',
    '```json\n[' + json + ']\n```',
    '```json\n' + JSON.stringify({ ...report, decision: 'resume' }) + '\n```',
  ])
    assert.throws(() => parseDecision(reply));
  assert.throws(
    () =>
      parseDecision(
        '```json\n' + JSON.stringify({ ...report, evidence: [] }) + '\n```',
      ),
    /requires replay evidence/,
  );
});
