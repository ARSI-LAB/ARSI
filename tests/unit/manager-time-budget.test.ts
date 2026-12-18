import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { parse, stringify } from 'yaml';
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
