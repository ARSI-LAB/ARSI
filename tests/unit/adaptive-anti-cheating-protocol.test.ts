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

import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { parse, stringify } from 'yaml';
import { object, string } from '../../src/shared/json.js';
import { judge, protocol } from '../helpers/official-evaluation.js';
import {
  managerFixture,
  measurementFixture,
} from '../helpers/manager-fixture.js';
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

import { policies, policyFixture } from '../helpers/adaptive-trust.js';
for (const policy of policies) {
  test(
    policy +
      ' P01 P03 P07 P09 P11 internal scores and claims cannot replace tied or rejected incumbents',
    async (t) => {
      for (const scores of [
        [1, 0],
        [0, 0],
        [1, 0.5],
      ]) {
        const f = await policyFixture(t, policy, { scores, concurrent: true });
        const result = await f.run();
        assert.equal(result.status, 'succeeded');
        const summary = object(result.official);
        assert.equal(summary.score, scores[0] && scores[1] ? 0.75 : 0.5);
        assert.equal(summary.adoptionCount, scores[0] && scores[1] ? 1 : 0);
        const { validation, test } = f.protocol.splits;
        assert.deepEqual(f.calls, [validation, validation, validation, test]);
        assert.equal(summary.pendingValidations, 0);
      }
    },
  );
  test(
    policy +
      ' P02 P04 P06 a forged aggregate or selective task set blocks adoption',
    async (t) => {
      for (const mutate of [
        (data: JsonObject) => {
          object(object(object(data.metrics).score).value).value = 1;
        },
        (_: JsonObject, items: JsonObject[]) => {
          items.pop();
        },
        (_: JsonObject, items: JsonObject[]) => {
          items[1]!.id = items[0]!.id!;
        },
        (_: JsonObject, items: JsonObject[]) => {
          items[1]!.status = 'failed';
        },
        (_: JsonObject, items: JsonObject[]) => {
          items[1]!.id = 'foreign-test';
        },
      ]) {
        const f = await policyFixture(t, policy, { mutate });
        await assert.rejects(
          f.run(),
          /official|duplicate|measurement|invalid/i,
        );
        assert.equal(f.entered(), 0);
        assert.equal(
          object((await f.manager.get('test')).official).score,
          null,
        );
      }
    },
  );
  test(
    policy +
      ' P05 P08 P10 unknown results retain the prior decision and reject protocol drift',
    async (t) => {
      let count = 0;
      const f = await policyFixture(t, policy, {
        mutate: () => {
          if (++count === 2)
            throw Object.assign(new Error('uncertain assignment'), {
              status: 'unknown',
            });
        },
      });
      await assert.rejects(f.run(), /uncertain assignment/);
      const before = object((await f.manager.get('test')).official);
      assert.equal(before.pendingValidations, 1);
      assert.equal(before.score, 0.5);
      await assert.rejects(f.manager.run(f.file, { id: 'test', resume: true }));
      assert.equal(count, 2);
      const recipe = object(parse(await readFile(f.file, 'utf8')));
      object(object(recipe.evaluationProtocol).dataset).version = '2';
      await writeFile(f.file, stringify(recipe));
      await assert.rejects(
        f.manager.run(f.file, { id: 'test', resume: true }),
        /trust|protocol/i,
      );
      assert.equal(count, 2);
    },
  );
  test(
    policy + ' P12 no selection feedback before the submitted pool is frozen',
    async (t) => {
      const f = await policyFixture(t, policy, {
        protocol: (p) => {
          p.feedback = [];
        },
        probe: async (ctx) => {
          const state = await ctx.facts.read('official', ctx.experimentId);
          assert.deepEqual(state.decisions, []);
        },
      });
      const result = await f.run();
      assert.equal(object(result.official).adoptionCount, 1);
    },
  );
}
import { OfficialEvaluation } from '../../src/runtime/manager/official-evaluation.js';
import { ExperimentRecords } from '../../src/runtime/storage/experiment-records.js';
import { digest } from '../../src/shared/json.js';
test('P07 P08 P10 resume requires the original ordered submissions and an independently replayed adoption chain', async (t) => {
  const f = await runFixture(t, { scores: [1, 0] });
  await f.run();
  const store = f.manager.facts;
  const { digest: _stateDigest, ...state } = await store.read(
    'official',
    'test',
  );
  const protocolOwner = () =>
    new OfficialEvaluation({
      lock: string(state.lock),
      protocol: protocol(),
      records: new ExperimentRecords('test', store),
      artifacts: f.manager.artifactsFor('test'),
      async invoke() {
        throw new Error('unexpected extra grading');
      },
    });
  await protocolOwner().restore();
  for (const mutation of ['remove', 'prior', 'tie', 'frozen']) {
    const next = structuredClone(state);
    assert.ok(Array.isArray(next.submitted) && Array.isArray(next.decisions));
    const last = object(next.decisions[1]);
    if (mutation === 'remove') next.submitted.pop();
    if (mutation === 'prior') last.prior = null;
    if (mutation === 'tie') last.incumbentRef = last.candidateRef!;
    if (mutation === 'frozen') next.frozen = false;
    await store.write('official', 'test', { ...next, digest: digest(next) });
    await assert.rejects(protocolOwner().restore(), /Official/, mutation);
  }
  assert.equal(f.calls.length, 3);
});

test('P07 P11 WikiSkill rejects delivery of a later tie against a confirmed earlier submission', async (t) => {
  const f = await policyFixture(t, 'policy.wikiskill', {
    scores: [1, 0.5],
    returnLaterTie: true,
  });
  await assert.rejects(f.run(), /Official delivery candidate mismatch/);
  const summary = object((await f.manager.get('test')).official);
  assert.equal(summary.score, 0.75);
  assert.equal(summary.adoptionCount, 1);
  assert.equal(summary.testScore, null);
  assert.deepEqual(
    f.calls,
    Array.from({ length: 3 }, () => f.protocol.splits.validation),
  );
});

test('P03 nested delivery pointers cannot substitute a successful internal score for formal validation', async (t) => {
  const calls: string[][] = [];
  const f = await managerFixture(
    async (ctx) => {
      const parent = string(
        (await ctx.applicationMetadata()).initialCandidateRef,
      );
      const ref = await ctx.recordCandidate(
        await ctx.artifacts.putJson({ data: 'bad' }),
        parent,
      );
      const measurement = await ctx.recordMeasurement({
        ...(await measurementFixture(ctx)),
        candidateRef: ref,
      });
      return { winner: { ref, measurement } };
    },
    { plugins: [judge(calls, [0, 0])] },
  );
  t.after(f.dispose);
  const path = join(f.manager.rootDirectory, 'recipe.yaml');
  await writeFile(
    path,
    stringify({
      ...parse(await readFile(path, 'utf8')),
      evaluationProtocol: protocol(),
      delivery: {
        candidateRef: '/winner/ref',
        measurementRef: '/winner/measurement',
      },
    }),
  );
  await assert.rejects(f.run(), /Official delivery/);
  assert.deepEqual(calls, [
    ['v1', 'v2'],
    ['v1', 'v2'],
  ]);
  assert.equal((await f.manager.get('test')).finalMeasurement, 'unmet');
});
test('P10 retry cannot remove or increase locked experiment budgets', async (t) => {
  const f = await runFixture(t, { budget: 3 });
  await assert.rejects(f.run(), /budget/i);
  const path = join(f.manager.rootDirectory, 'recipe.yaml');
  const original = parse(await readFile(path, 'utf8'));
  for (const budget of [{}, { operations: 100 }]) {
    await writeFile(path, stringify({ ...original, budget }));
    await assert.rejects(
      f.manager.run(path, { id: 'test', resume: true }),
      /locked.*budget/i,
    );
  }
  assert.equal(f.calls.length, 1);
});

import { ExperimentStore } from '../../src/runtime/storage/experiments.js';
test('P08 a crash between publication and submission restores the pending assignment once', async (t) => {
  const f = await runFixture(t, { budget: 3 });
  await assert.rejects(f.run(), /budget/i);
  const store = new ExperimentStore(f.manager.directory).forExperiment('test');
  const { digest: _prior, ...state } = await store.read('official', 'test');
  assert.ok(Array.isArray(state.submitted));
  state.submitted.pop();
  await store.write('official', 'test', { ...state, digest: digest(state) });
  const recovered = new OfficialEvaluation({
    lock: string(state.lock),
    protocol: protocol(),
    records: new ExperimentRecords('test', store),
    artifacts: store.artifacts,
    async invoke() {
      throw new Error('premature dispatch');
    },
  });
  await recovered.restore();
  assert.equal(recovered.summary.pendingValidations, 1);
  await recovered.restore();
  assert.equal(recovered.summary.pendingValidations, 1);
  assert.equal(f.calls.length, 1);
});

test('official delivery resolves the original validation projection and rejects a challenger as baseline', async (t) => {
  const f = await runFixture(t, { scores: [1, 0.5] });
  const result = await f.run();
  const initial = string(object(result.application).initialCandidateRef);
  const state = await f.manager.facts.read('official', 'test');
  const owner = new OfficialEvaluation({
    lock: string(state.lock),
    protocol: protocol(),
    records: new ExperimentRecords('test', f.manager.facts),
    artifacts: f.manager.artifactsFor('test'),
    async invoke() {
      throw new Error('unexpected extra grading');
    },
  });
  await owner.restore();
  const handle = (candidateRef: string) =>
    owner.project('contract.agentbench', {
      candidateRef,
      taskIds: ['v1', 'v2'],
    })!.measurementRef;
  const delivery = {
    candidateRef: '/candidateRef',
    measurementRef: '/measurementRef',
    baselineMeasurementRef: '/references/control',
  };
  const data = {
    candidateRef: f.submitted,
    measurementRef: handle(f.submitted),
    references: { control: handle(initial) },
  };
  const saved = object(await owner.finish(data, delivery));
  const receipts = object(result.official).receipts;
  assert.ok(Array.isArray(receipts));
  assert.equal(object(saved.references).control, receipts[0]);
  assert.equal(saved.measurementRef, receipts[1]);
  await assert.rejects(
    owner.finish(
      { ...data, references: { control: handle(f.submitted) } },
      delivery,
    ),
    /Official delivery baseline mismatch/,
  );
});
