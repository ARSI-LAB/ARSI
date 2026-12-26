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
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { JsonObject } from '../../src/contracts/index.js';
import { object, string } from '../../src/shared/json.js';
import { createEvidenceSource } from '../../src/plugins/shared/evaluator-adapter/evidence-source.js';
import type { EvidenceApi } from '../../src/plugins/shared/evaluator-adapter/evidence-sdk.js';
import type { HarnessItem } from '../../src/plugins/shared/evaluator-adapter/evidence-index.js';

async function execution(t: TestContext) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'arsi-execution-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'sdk'));
  const item: HarnessItem = {
    id: 'one',
    attemptId: 'attempt',
    outcome: 'passed',
    score: 1,
    solveMs: 10,
    totalTokens: 22,
    complete: true,
    timeout: false,
  };
  const observation: JsonObject = {
    task: {
      inputs: [
        {
          prompt:
            'Use a local tool. ' + 'x'.repeat(400) + ' Check independently.',
          solution: 'private',
        },
      ],
    },
    deliverables: { status: 'unsupported', items: [] },
    behavior: {
      status: 'ok',
      data: {
        tools: [
          { name: 'bash', calls: 6, failures: 1, missing: 1, repeated: 0 },
        ],
        calls: [
          'succeeded',
          'failed',
          'missing',
          'succeeded',
          'succeeded',
          'unknown',
        ].map((status, i) => ({
          status,
          stepId: i + 4,
          name: 'bash',
          durationMs: 10,
          arguments: 'private',
          output: 'private',
        })),
        complete: true,
        testAfterModification: 'unknown',
        shellTestHints: [{ stepId: 4, callId: 'private' }],
      },
    },
    assessment: { score: 1 },
    verification: { checks: ['private'] },
  };
  const sdk: EvidenceApi = {
    async openHarnessEvidence({ fields }) {
      assert.ok(
        fields.every((f) =>
          [
            'performance',
            'task',
            'behavior',
            'trajectory',
            'deliverables',
            'resources',
          ].includes(f),
        ),
      );
      return {
        runId: 'run',
        snapshot: 'snapshot',
        async getAttempt(key, requested) {
          assert.ok(requested.every((f) => fields.includes(f)));
          return {
            key,
            selected: true,
            committed: true,
            snapshot: 'snapshot',
            ...observation,
          };
        },
        async readSteps(_, query) {
          assert.deepEqual(Object.keys(query).sort(), [
            'limit',
            'maxBytes',
            'offset',
          ]);
          const start = Number(query.offset);
          const items = Array.from({ length: 12 }, (_, i) => ({
            stepId: i + 1,
            source: 'agent',
            message: 'private',
          })).slice(start, start + Number(query.limit));
          return {
            items,
            total: 12,
            complete: true,
            nextOffset: start + items.length < 12 ? start + items.length : null,
          };
        },
        async listAttempts() {
          throw new Error('unexpected');
        },
        async readEvidence() {
          throw new Error('unexpected');
        },
      };
    },
    async compareHarnessRuns() {
      throw new Error('unexpected');
    },
  };
  const source = createEvidenceSource(
    sdk,
    dir,
    {
      items: [item],
      candidateRef: 'base',
      relativeRoot: '',
      runId: 'run',
      snapshot: 'snapshot',
    },
    'execution',
    new AbortController().signal,
    {},
    'measurement',
    { focus: 'quality', query: true, comparable: false },
  );
  return {
    observation,
    sample: () =>
      source.sample(item, {
        agentRef: 'agent',
        view: 'execution',
        focus: 'quality',
        mode: 'query',
        textOnly: false,
      }),
    steps: (focus: string, offset = 0) =>
      source.read(item, 'steps', offset, { focus }, 4096),
    list: () => source.read(item, 'deliverables', 0, {}, 4096),
  };
}

test('execution samples preserve task constraints, distinguish missing listings, and omit private entries', async (t) => {
  const { observation, sample, list } = await execution(t);
  const initial = await sample();
  assert.match(string(object(initial.task).prompt), /Check independently\.$/);
  assert.equal(object(initial.task).truncated, undefined);
  assert.equal(initial.listedDeliverables, 0);
  assert.deepEqual(object(initial.behavior).shellTestHints, [{ stepId: 4 }]);
  assert.equal(object(initial.behavior).testAfterModification, undefined);
  assert.doesNotMatch(JSON.stringify(initial), /private|score|verification/);
  observation.deliverables = {
    status: 'observed',
    items: [{ stage: 'verify', kind: 'artifact', size: 999 }],
  };
  assert.deepEqual(await sample(), initial);
  observation.deliverables = { status: 'missing' };
  assert.equal((await sample()).listedDeliverables, undefined);
  assert.deepEqual((await list()).result, { status: 'missing' });
  observation.deliverables = {
    items: [
      { stage: 'solve', kind: 'artifact', status: 'missing', path: 'private' },
    ],
  };
  observation.task = {
    inputs: [{ prompt: 'START' + '🧪'.repeat(1100) + 'END' }],
  };
  const after = await sample();
  assert.equal(after.listedDeliverables, 1);
  assert.equal(after.missingDeliverables, 1);
  const task = object(after.task);
  assert.equal(task.truncated, true);
  assert.equal(Array.from(string(task.prompt)).length, 1000);
  assert.match(string(task.prompt), /^START.*….*END$/su);
  assert.doesNotMatch(JSON.stringify((await list()).result), /private/);
});

test('focused step pages use observed calls, failures and tail positions without content', async (t) => {
  const { steps, observation } = await execution(t);
  const first = await steps('tools');
  assert.equal(first.result.total, 6);
  assert.equal(first.nextOffset, 4);
  const next = await steps('tools', first.nextOffset);
  assert.equal(next.nextOffset, undefined);
  const issues = await steps('failures');
  assert.deepEqual(issues.result.items, [
    { stepId: 5, calls: [{ name: 'bash', durationMs: 10, status: 'failed' }] },
    { stepId: 6, calls: [{ name: 'bash', durationMs: 10, status: 'missing' }] },
  ]);
  const tail = await steps('last');
  assert.deepEqual(
    tail.result.items,
    [9, 10, 11, 12].map((stepId) => ({ stepId, source: 'agent', calls: [] })),
  );
  assert.doesNotMatch(
    JSON.stringify([first, next, issues, tail]),
    /private|score|verification/,
  );
  observation.behavior = { status: 'missing' };
  assert.deepEqual((await steps('tools')).result, { status: 'missing' });
});
