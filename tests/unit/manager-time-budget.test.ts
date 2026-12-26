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
import { readFile, writeFile } from 'node:fs/promises';
import test from 'node:test';
import { parse, stringify } from 'yaml';
import { ObservationQueries } from '../../src/runtime/services/observation.js';
import { object, string } from '../../src/shared/json.js';
import { managerFixture } from '../helpers/manager-fixture.js';

test('Manager records partial Policy output when elapsedWallMs is exhausted', async (t) => {
  const elapsedWallMs = 3000;
  const deadline = new AbortController();
  const nativeTimeout = AbortSignal.timeout;
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.method(AbortSignal, 'timeout', (ms: number) =>
    ms === elapsedWallMs ? deadline.signal : nativeTimeout(ms),
  );
  let calls = 0;
  const fixture = await managerFixture(
    async (context) => {
      if (++calls === 1) return { measurementRef: 'confirmed' };
      // Expire only after the first result and state update are checkpointed.
      t.mock.timers.tick(elapsedWallMs);
      deadline.abort(new DOMException('Experiment timeout', 'TimeoutError'));
      context.signal.throwIfAborted();
      return { measurementRef: 'unfinished' };
    },
    {
      budget: { elapsedWallMs },
      policy: {
        state_schema: { type: 'object' },
        state: { best: null },
        steps: [
          { id: 'measure', type: 'invoke', use: 'driver' },
          {
            id: 'search',
            type: 'if',
            if: true,
            then: {
              steps: [
                {
                  id: 'adopt',
                  type: 'state',
                  state: {
                    best: '${{ steps.measure.output.measurementRef }}',
                  },
                },
                { id: 'next', type: 'invoke', use: 'driver' },
              ],
            },
          },
        ],
        output: {
          best: '${{ state.best }}',
          first: '${{ steps.measure.output.measurementRef }}',
        },
      },
    },
  );
  try {
    await assert.rejects(fixture.run(), { name: 'TimeoutError' });
    const result = await fixture.manager.get('test');
    assert.equal(result.stopReason, 'budget-exhausted');
    assert.equal(result.budgetMetric, 'elapsedWallMs');
    assert.deepEqual(result.partialOutput, {
      best: 'confirmed',
      first: 'confirmed',
    });
    assert.equal(result.output, undefined);
    assert.equal(calls, 2);
    await assert.rejects(
      fixture.manager.run(string(result.recipePath), {
        id: 'test',
        resume: true,
      }),
      /Experiment wall-time budget exceeded/,
    );
    const expired = await fixture.manager.get('test');
    assert.equal(expired.budgetMetric, 'elapsedWallMs');
    assert.deepEqual(expired.partialOutput, result.partialOutput);
    assert.deepEqual(expired.usage, result.usage);
    assert.equal(calls, 2);
  } finally {
    await fixture.dispose();
  }
});

test('Manager enforces and displays an explicit operation limit and counts resumed calls when it is omitted', async () => {
  let calls = 0;
  const fixture = await managerFixture(
    async () => ({ measurementRef: `m${++calls}` }),
    {
      budget: { operations: 2, evaluationRuns: 4 },
      policy: {
        state_schema: { type: 'object' },
        state: {},
        steps: [
          { id: 'first', type: 'invoke', use: 'driver' },
          { id: 'second', type: 'invoke', use: 'driver' },
        ],
        output: {},
      },
    },
  );
  try {
    await assert.rejects(fixture.run(), /Budget exceeded: operations/);
    const result = await fixture.manager.get('test');
    assert.equal(result.stopReason, 'budget-exhausted');
    assert.equal(result.budgetMetric, 'operations');
    assert.equal(calls, 1);
    const queries = new ObservationQueries(
      fixture.manager.facts,
      fixture.manager.artifactsFor,
      fixture.manager.directory,
    );
    const capped = await queries.overview('test');
    assert.equal(capped.limits.operations, 2);
    assert.equal(capped.usage?.operations, 2);

    const recipePath = string(result.recipePath);
    const recipe = object(parse(await readFile(recipePath, 'utf8')));
    delete object(recipe.budget).operations;
    await writeFile(recipePath, stringify(recipe));
    const resumed = await fixture.manager.run(recipePath, {
      id: 'test',
      resume: true,
    });
    assert.equal(resumed.status, 'succeeded');
    assert.equal(calls, 2);
    const uncapped = await queries.overview('test');
    assert.equal(uncapped.usage?.operations, 3);
    assert.equal(uncapped.limits.operations, undefined);
    assert.equal(uncapped.limits.evaluationRuns, 4);
  } finally {
    await fixture.dispose();
  }
});
