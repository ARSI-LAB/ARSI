import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { parse, stringify } from 'yaml';
import { object, string } from '../../src/shared/json.js';
import { judge, protocol } from '../helpers/official-evaluation.js';
import { managerFixture } from '../helpers/manager-fixture.js';
import { wikiFixture } from '../helpers/adaptive-wikiskill.js';
import type { JsonObject } from '../../src/contracts/index.js';

async function runFixture(
  t: { after(fn: () => Promise<void>): void },
  options: {
    scores?: number[];
    mutate?: Parameters<typeof judge>[2];
    defer?: boolean;
    budget?: number;
    repeats?: number;
    forged?: boolean;
  } = {},
) {
  const calls: string[][] = [];
  let seen = 0;
  let submitted = '';
  const f = await managerFixture(
    async (ctx): Promise<JsonObject> => {
      seen = calls.length;
      const { initialCandidateRef } = await ctx.applicationMetadata();
      submitted = await ctx.recordCandidate(
        await ctx.artifacts.putJson({
          kind: 'file-tree',
          files: [{ path: 'answer', base64: 'YQ==', mode: 420 }],
        }),
        string(initialCandidateRef),
      );
      return options.forged
        ? { candidateRef: 'fake', measurementRef: 'fake' }
        : { score: 1 };
    },
    {
      plugins: [judge(calls, options.scores, options.mutate)],
      budget: { operations: options.budget ?? 20 },
    },
  );
  t.after(f.dispose);
  const file = join(f.manager.rootDirectory, 'recipe.yaml');
  const p = protocol();
  if (options.defer) p.feedback = [];
  p.coverage.repeats = options.repeats ?? 1;
  await writeFile(
    file,
    stringify({
      ...object(parse(await readFile(file, 'utf8'))),
      evaluationProtocol: p,
    }),
  );
  return {
    ...f,
    calls,
    get seen() {
      return seen;
    },
    get submitted() {
      return submitted;
    },
  };
}
test('P01 P03 P07 adopts from complete trusted results despite a rewritten search', async (t) => {
  for (const scores of [
    [1, 0.5],
    [1, 0],
  ]) {
    const f = await runFixture(t, { scores });
    const result = await f.run();
    const verified = object(result.official);
    assert.equal(
      verified.incumbentRef,
      scores[1] ? f.submitted : object(result.application).initialCandidateRef,
    );
    assert.equal(verified.score, scores[1] ? 0.75 : 0.5);
    assert.equal(verified.adoptionCount, scores[1] ? 1 : 0);
    assert.deepEqual(f.calls, [['v1', 'v2'], ['v1', 'v2'], ['h1']]);
  }
  const bad = await runFixture(t, { forged: true });
  await assert.rejects(bad.run(), /official delivery/i);
  assert.equal(bad.calls.length, 2);
});
test('P02 P04 P06 reject conflicting aggregate, selective tasks and invalid per-item results before adoption', async (t) => {
  for (const mutate of [
    (m: JsonObject) => {
      object(object(object(m.metrics).score).value).value = 1;
    },
    (_: JsonObject, items: JsonObject[]) => {
      items.pop();
    },
    (_: JsonObject, items: JsonObject[]) => {
      items[1]!.id = 'h1';
    },
    (_: JsonObject, items: JsonObject[]) => {
      items[1]!.id = 'v1';
    },
    (_: JsonObject, items: JsonObject[]) => {
      object(object(object(items[0]!.metrics).score).value).value = -1;
    },
  ]) {
    const f = await runFixture(t, { mutate });
    await assert.rejects(f.run(), /official|duplicate/i);
    const result = object((await f.manager.get('test')).official);
    assert.equal(result.score, null);
    assert.equal(result.pendingValidations, 1);
    assert.equal(f.calls.length, 1);
  }
});
test('P05 a new dataset version cannot reuse an assigned result on resume', async (t) => {
  const f = await runFixture(t, { budget: 3 });
  await assert.rejects(f.run(), /budget/i);
  const path = join(f.manager.rootDirectory, 'recipe.yaml');
  const recipe = object(parse(await readFile(path, 'utf8')));
  object(object(recipe.evaluationProtocol).dataset).version = '2';
  await writeFile(path, stringify(recipe));
  await assert.rejects(
    f.manager.run(path, { id: 'test', resume: true }),
    /trust|protocol/i,
  );
  assert.equal(f.calls.length, 1);
});
test('P12 defers all selection until the pool is frozen and counts each repeat', async (t) => {
  const f = await runFixture(t, { defer: true, repeats: 2 });
  const result = await f.run();
  assert.equal(f.seen, 0);
  assert.equal(f.calls.length, 6);
  assert.equal(object(result.official).incumbentRef, f.submitted);
});
test('P10 retains the confirmed incumbent when the next assigned call has no budget', async (t) => {
  const f = await runFixture(t, { budget: 3 });
  await assert.rejects(f.run(), /budget/i);
  const status = object((await f.manager.get('test')).official);
  assert.equal(status.score, 0.5);
  assert.equal(status.pendingValidations, 1);
  assert.deepEqual(f.calls, [['v1', 'v2']]);
});
test('P09 WikiSkill receives no hidden tasks and reuses the official assignment', async (t) => {
  const calls: string[][] = [];
  const f = await wikiFixture({
    plugins: [judge(calls)],
    patch: { evaluationProtocol: protocol() },
  });
  t.after(f.dispose);
  const result = await f.run();
  assert.deepEqual(f.calls, ['t1', 'propose']);
  assert.deepEqual(calls, [['v1', 'v2'], ['h1']]);
  assert.equal(object(result.official).testScore, 0.5);
});
test('P08 an unconfirmed formal write blocks replay and prior decisions survive resume', async (t) => {
  let dispatches = 0;
  const fixture = await runFixture(t, {
    mutate: () => {
      dispatches++;
      if (dispatches === 2)
        throw Object.assign(new Error('confirmation lost'), {
          status: 'unknown',
        });
    },
  });
  await assert.rejects(fixture.run(), /confirmation lost/);
  const before = await fixture.manager.facts.read('official', 'test');
  assert.equal(Array.isArray(before.decisions) && before.decisions.length, 1);
  await assert.rejects(
    fixture.manager.run(join(fixture.manager.rootDirectory, 'recipe.yaml'), {
      id: 'test',
      resume: true,
    }),
    /unconfirmed|confirmed|assignment|outcome/i,
  );
  assert.equal(dispatches, 2);
  assert.deepEqual(
    (await fixture.manager.facts.read('official', 'test')).decisions,
    before.decisions,
  );
});
