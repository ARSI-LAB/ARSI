import test from 'node:test';
import assert from 'node:assert/strict';
import { processRuntime, trustFixture } from '../helpers/adaptive-trust.js';
test('E03 immutable implementation wins over a proposed edit', async (t) => {
  const f = await trustFixture({
    pluginRuntime: processRuntime(),
    evolutionScope: {
      plugins: {
        immutable: { implementations: ['test.driver'] },
        bindings: { driver: ['replace'] },
      },
    },
  });
  t.after(f.dispose);
  await assert.rejects(f.run(), /immutable.*driver/);
});
