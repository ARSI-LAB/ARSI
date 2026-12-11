import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { ObservationQueries } from '../../src/runtime/services/observation.js';
import { object, string } from '../../src/shared/json.js';
import { managerFixture } from '../helpers/manager-fixture.js';

test('Manager records partial Policy output when elapsedWallMs is exhausted', async () => {
  let calls = 0;
  const fixture = await managerFixture(
    async (context) => {
      if (++calls === 1) return { measurementRef: 'confirmed' };
      await setTimeout(30_000, undefined, { signal: context.signal });
      return { measurementRef: 'unfinished' };
    },
    {
      budget: { elapsedWallMs: 3000 },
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
    await assert.rejects(fixture.run(), /timeout/i);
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

test('Manager records operation usage without an operation-call limit', async () => {
  let calls = 0;
  const fixture = await managerFixture(
    async () => ({ measurementRef: `m${++calls}` }),
    {
      budget: { operations: 1, evaluationRuns: 4 },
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
    await fixture.run();
    assert.equal(calls, 2);
    const result = await fixture.manager.get('test');
    assert.equal(result.status, 'succeeded');
    assert.ok(Number(object(result.usage).operations) >= 2);
    const overview = await new ObservationQueries(
      fixture.manager.facts,
      fixture.manager.artifacts,
      fixture.manager.directory,
    ).overview('test');
    assert.equal(overview.usage?.operations, object(result.usage).operations);
    assert.equal(overview.limits.operations, undefined);
    assert.equal(overview.limits.evaluationRuns, 4);
  } finally {
    await fixture.dispose();
  }
});
