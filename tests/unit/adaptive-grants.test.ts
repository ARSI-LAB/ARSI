import test from 'node:test';
import assert from 'node:assert/strict';
import { processRuntime, trustFixture } from '../helpers/adaptive-trust.js';
test('locks execution and editing independently', async (t) => {
  const f = await trustFixture({ pluginRuntime: processRuntime() });
  t.after(f.dispose);
  assert.equal((await f.run()).status, 'succeeded');
});
test('legacy Recipe still runs without adaptive options', async (t) => {
  const f = await trustFixture({});
  t.after(f.dispose);
  assert.equal((await f.run()).status, 'succeeded');
});
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { parse, stringify } from 'yaml';
import { object } from '../../src/shared/json.js';
test('retry cannot grant new services after an interrupted initialization', async (t) => {
  const f = await trustFixture({ pluginRuntime: processRuntime() }, () => {
    throw new Error('interrupted');
  });
  t.after(f.dispose);
  await assert.rejects(f.run(), /interrupted/);
  const path = join(f.manager.rootDirectory, 'recipe.yaml');
  const recipe = object(parse(await readFile(path, 'utf8')));
  object(recipe.pluginRuntime).added = {
    services: ['readCandidate'],
    invoke: [],
  };
  await writeFile(path, stringify(recipe));
  await assert.rejects(
    f.manager.run(path, { id: 'test', resume: true }),
    /locked experiment trust/,
  );
});
test('frozen binding config cannot change across resume', async (t) => {
  const f = await trustFixture(
    {
      pluginRuntime: processRuntime(),
      evolutionScope: { plugins: { immutable: { bindings: ['driver'] } } },
    },
    () => {
      throw new Error('interrupted');
    },
  );
  t.after(f.dispose);
  await assert.rejects(f.run(), /interrupted/);
  const path = join(f.manager.rootDirectory, 'recipe.yaml');
  const recipe = object(parse(await readFile(path, 'utf8')));
  object(object(recipe.bindings).driver).config = { changed: true };
  await writeFile(path, stringify(recipe));
  await assert.rejects(
    f.manager.run(path, { id: 'test', resume: true }),
    /immutable|locked experiment trust/,
  );
});
import { wikiFixture } from '../helpers/adaptive-wikiskill.js';
test('a scoped WikiSkill Recipe runs the unmodified training loop before any generated binding', async (t) => {
  const f = await wikiFixture();
  t.after(f.dispose);
  assert.equal((await f.run()).status, 'succeeded');
  assert.deepEqual(f.calls, ['v1', 't1', 'propose', 'h1']);
});
