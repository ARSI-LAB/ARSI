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

import { readDecision } from '../../src/plugins/watchdog-agent/service.js';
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

test('Watchdog permits one syntax correction and forbids decision changes', async () => {
  const malformed = json.replace('["worker.log"]', '["worker.log",]');
  let calls = 0;
  const format = async () => {
    calls++;
    return json;
  };
  assert.deepEqual(await readDecision(malformed, format), report);
  await assert.rejects(
    readDecision(malformed, async () => malformed),
    SyntaxError,
  );
  await assert.rejects(
    readDecision(malformed, async () => json.replace('retry', 'continue')),
    /changed decision/,
  );
  await assert.rejects(
    readDecision(json.replace('retry', 'unknown'), format),
    /Invalid Watchdog/,
  );
  assert.equal(calls, 1);
});
