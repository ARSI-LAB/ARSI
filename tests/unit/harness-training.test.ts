import assert from 'node:assert/strict';
import test from 'node:test';
import {
  readRun,
  readCandidateMeasurements,
  aggregateRuns,
} from '../../src/plugins/shared/agent-editing/trace-search/training.js';
import type { RuntimeContext } from '../../src/contracts/index.js';
test('k distinct observations retain missing, cancelled and incomparable grades as unknown', async () => {
  const artifacts = new Map<string, unknown>([
    [
      'items',
      {
        items: [
          {
            id: 'a',
            status: 'succeeded',
            coverage: 'complete',
            comparisonKey: 'conditions',
            evaluation: { artifactRef: 'feedback' },
          },
        ],
      },
    ],
    ['feedback', { scoreStatus: 'valid', passed: true, itemId: 'a' }],
  ]);
  const ctx = {
    signal: new AbortController().signal,
    readMeasurement: async (ref: string) => ({
      ref,
      candidateRef: 'H',
      itemsRef: 'items',
      comparisonKey: ref === 'different' ? 'changed' : 'same',
      status: ref === 'cancel' ? 'cancelled' : 'succeeded',
    }),
    artifacts: { readJson: async (r: string) => artifacts.get(r) },
  } as unknown as RuntimeContext;
  const run = async (r: string, candidate = 'H') => {
    const [m] = await readCandidateMeasurements(ctx, candidate, [r]);
    return readRun(ctx, m!, ['a', 'missing']);
  };
  const two = aggregateRuns([await run('1'), await run('2')], ['a', 'missing']);
  assert.equal(two[0]!.passCount, 2);
  assert.ok(two[0]!.key);
  assert.equal(two[1]!.key, null);
  for (const ref of ['cancel', 'different'])
    assert.equal(
      aggregateRuns([await run('1'), await run(ref)], ['a', 'missing'])[0]!.key,
      null,
    );
  await assert.rejects(run('1', 'other'), /another candidate/);
});
