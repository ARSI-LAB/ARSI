import test from 'node:test';
import assert from 'node:assert/strict';
import { processRuntime, trustFixture } from '../helpers/adaptive-trust.js';
for (const [name, trust, minimumIsolation] of [
  ['I01', 'untrusted', ['separateProcess']],
  ['I02', 'cooperative', ['unknownGuarantee']],
] as const)
  test(
    name + ' rejects insufficient isolation before initialization',
    async (t) => {
      let starts = 0;
      const f = await trustFixture(
        {
          pluginRuntime: {
            ...processRuntime(),
            execution: { trust, minimumIsolation: [...minimumIsolation] },
          },
        },
        () => {
          starts++;
        },
      );
      t.after(f.dispose);
      await assert.rejects(f.run(), /minimumIsolation|insufficient isolation/);
      assert.equal(starts, 0);
    },
  );
