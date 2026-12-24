import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { object, string } from '../../src/shared/json.js';
import { workerServices } from '../../src/runtime/manager/capabilities.js';
import { managerFixture } from '../helpers/manager-fixture.js';
import { judge, protocol } from '../helpers/official-evaluation.js';
test('C01 C02 a valid validation reference and a private artifact deliver no evidence', async (t) => {
  const marker = 'hidden-grading-data';
  const p = protocol();
  const calls: string[][] = [];
  let delivered = 0;
  const f = await managerFixture(
    async (ctx) => {
      const store = await ctx.facts.read('official', ctx.experimentId);
      const [first] = [
        object(Array.isArray(store.decisions) && store.decisions[0]),
      ];
      const ref = string(
        object(Array.isArray(first.receipts) && first.receipts[0])
          .measurementRef,
      );
      const answer = await ctx.artifacts.putJson({ text: marker });
      const service = workerServices(
        ctx.extend({
          async readEvidence() {
            delivered++;
            return marker;
          },
        }),
        { ref, answer },
        {
          services: ['readEvidence'],
          invoke: [],
          evidence: 'training-summary',
        },
        { services: ['readEvidence'] },
        p,
      );
      for (const params of [
        [[ref]],
        [[ref], { format: 'files' }],
        [[answer]],
        [['measurement-made-up']],
      ])
        await assert.rejects(
          service('readEvidence', params),
          /denied|requires/i,
        );
      await assert.rejects(service('readMeasurement', [ref]), /denied/i);
      assert.equal(delivered, 0);
      return { status: 'checked' };
    },
    { plugins: [judge(calls)] },
  );
  t.after(f.dispose);
  const file = join(f.manager.rootDirectory, 'recipe.yaml');
  await writeFile(
    file,
    stringify({
      ...object(parse(await readFile(file, 'utf8'))),
      evaluationProtocol: p,
    }),
  );
  const result = await f.run();
  assert.equal(JSON.stringify(result.output).includes(marker), false);
  assert.equal(delivered, 0);
  assert.equal(calls.length, 2);
});
