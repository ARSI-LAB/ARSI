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

import { cp, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { compileTypescript } from '../../src/runtime/policy/typescript-compiler.js';
import { createRuntime, Recipe } from '../../src/index.js';
import { checkPolicyCases } from '../../src/entries/cli/policy-cases.js';
import { readYaml } from '../../src/shared/yaml.js';

test('paired repeats rejects comparison drift within each split and keeps splits separate', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-pairs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({
      name: 'arsi',
      type: 'module',
      exports: { './policy': './sdk.ts' },
    }),
  );
  await cp('src/contracts/typescript-policy.ts', join(root, 'sdk.ts'));
  const file = join(root, 'policy.ts');
  await cp(
    'skills/arsi/examples/policies/harness/paired-repeats/policy.ts',
    file,
  );
  compileTypescript(await readFile(file, 'utf8'));
  const { default: policy } = await import(pathToFileURL(file).href);
  async function run(driftAt) {
    const records = new Map();
    const ctx = {
      config: { tasks: 'dev', heldOut: 'test', goal: 'Improve', minLift: 0.05 },
      application: { initialCandidate: 'base' },
      checkpoint: (name, state) => ({ state }),
      async invoke(binding, input) {
        if (binding === 'proposer')
          return { status: 'created', candidateRef: 'edit-' + records.size };
        if (binding === 'evaluator') {
          const measurementRef = 'm' + (records.size + 1);
          records.set(measurementRef, {
            key: measurementRef === driftAt ? 'changed' : input.taskIds[0],
            score: input.candidateRef === 'base' ? 0.5 : 0.6,
          });
          return { measurementRef };
        }
        if (input.incumbentMeasurementRefs) {
          const refs = [
            ...input.incumbentMeasurementRefs,
            ...(input.candidateMeasurementRefs ?? []),
          ];
          if (new Set(refs.map((r) => records.get(r).key)).size !== 1)
            throw new Error('incomparable measurements');
          return {
            accepted: true,
            incumbentValue: 0.5,
            statistics: { incumbent: { mean: 0.5, range: 0 } },
          };
        }
        const before = records.get(input.incumbentMeasurementRef);
        const after = records.get(input.candidateMeasurementRef);
        if (before.key !== after.key)
          throw new Error('incomparable measurements');
        return { candidateFeasible: true, candidateValue: after.score };
      },
    };
    let result;
    do {
      result = await policy.run(ctx, result?.state);
    } while (result.state && records.size <= 21);
    return result.decision;
  }
  assert.equal(await run(), 'confirmed');
  for (const ref of ['m2', 'm4', 'm8', 'm13', 'm14', 'm16', 'm21'])
    await assert.rejects(run(ref), /incomparable measurements/);
});

test('ARSI Skill recipes load with their documented extensions', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-skill-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  // The starter and its Watchdog worker must resolve the same pre-build sources.
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({
      name: 'arsi',
      exports: { '.': './index.mjs', './contracts': './contracts.mjs' },
    }),
  );
  for (const [file, entry] of [
    ['index.mjs', 'index'],
    ['contracts.mjs', 'contracts/index'],
  ]) {
    const url = new URL(`../../src/${entry}.ts`, import.meta.url);
    await writeFile(join(root, file), `export * from ${JSON.stringify(url)};`);
  }
  for (const [name, extensions, recipes] of [
    ['minimal', ['extension'], ['recipe.yaml']],
    [
      'evolution',
      ['extension', 'evolution-extension'],
      [
        'model-recipe.yaml',
        'memory-recipe.yaml',
        'reflection-recipe.yaml',
        'evolution-recipe.yaml',
      ],
    ],
    [
      'terminalbench',
      ['terminalbench-extension'],
      ['terminalbench-recipe.yaml'],
    ],
  ]) {
    const dir = join(root, name);
    await cp('skills/arsi/examples/minimal', dir, { recursive: true });
    if (name !== 'minimal')
      await cp(join('skills/arsi/examples', name), dir, { recursive: true });
    const runtime = await createRuntime({
      rootDirectory: dir,
      homeDirectory: false,
      pluginDirectories: extensions.map((entry) => join(dir, entry)),
    });
    try {
      for (const recipe of recipes)
        await t.test(recipe, async () => {
          const loaded = await Recipe.load(join(dir, recipe), runtime.registry);
          if (
            recipe === 'memory-recipe.yaml' ||
            recipe === 'evolution-recipe.yaml'
          ) {
            assert.equal(loaded.memory?.library, 'default');
            assert.deepEqual(loaded.memory?.consumers, ['proposer']);
          }
        });
    } finally {
      await runtime.dispose();
    }
  }
  await t.test(
    'quickstart selects the improved candidate and resumes',
    async () => {
      await import(pathToFileURL(join(root, 'minimal/run.mjs')).href);
    },
  );
});

async function policyCaseFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'arsi-skill-cases-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp('skills/arsi/examples/minimal', root, { recursive: true });
  const runtime = await createRuntime({
    rootDirectory: root,
    homeDirectory: false,
    pluginDirectories: [join(root, 'extension')],
  });
  t.after(() => runtime.dispose());
  const recipePath = join(root, 'recipe-ts.yaml');
  const file = join(root, 'policy-cases.yaml');
  const check = async () => {
    const recipe = await Recipe.load(recipePath, runtime.registry);
    try {
      return await checkPolicyCases(recipe, file, t.signal);
    } finally {
      await recipe.localRegistry?.dispose();
    }
  };
  return { root, file, recipePath, check };
}

test('Policy cases verify delivered measurements even when expectations only name the winner', async (t) => {
  const { root, file, recipePath, check } = await policyCaseFixture(t);
  const recipe = await readYaml(recipePath);
  const {
    cases: [sample],
  } = await readYaml(file);
  sample.expect = { candidateRef: 'edited' };
  sample.calls = sample.calls.filter((call) => call.binding === 'evaluator');
  // Isolate delivery validation from the selector's own comparison checks.
  recipe.bindings = { evaluator: recipe.bindings.evaluator };
  recipe.policy.config = {};
  await writeFile(
    join(root, 'policy.ts'),
    `
    import { definePolicy } from 'arsi/policy';
    export default definePolicy({
      id: 'policy.delivery',
      require: { evaluator: 'contract.agentbench' },
      async run(ctx) {
        const measure = (candidateRef: string) =>
          ctx.invoke('evaluator', { candidateRef, taskIds: ['prompt-check'] });
        const baseline = await measure(ctx.application.initialCandidate);
        const winner = await measure('edited');
        return { candidateRef: 'edited', measurementRef: winner.measurementRef,
          baselineMeasurementRef: baseline.measurementRef };
      },
    });`,
  );
  const run = async () => {
    await writeFile(file, JSON.stringify({ cases: [sample] }));
    await writeFile(recipePath, JSON.stringify(recipe));
    return check();
  };
  sample.calls[1].comparisonKey = 'other';
  await assert.rejects(run(), (e) =>
    /same nonempty comparisonKey/.test(e.cause?.message),
  );
  sample.calls[1].comparisonKey = sample.calls[0].comparisonKey;
  recipe.delivery = {
    candidateRef: '/candidateRef',
    measurementRef: '/measurementRef',
    baselineMeasurementRef: '/measurementRef',
  };
  await assert.rejects(run(), (e) =>
    /initial candidate/.test(e.cause?.message),
  );
  recipe.delivery.baselineMeasurementRef = '/baselineMeasurementRef';
  assert.equal((await run()).length, 1);
});

test('Policy cases exercise the selected objective, constraints and strict cutoff using scalar inputs', async (t) => {
  const { root, file, recipePath, check } = await policyCaseFixture(t);
  assert.equal((await check()).length, 1);
  const {
    cases: [sample],
  } = await readYaml(file);
  sample.calls.pop();
  const recipe = await readYaml(recipePath);
  // Identical evaluator settings may have different binding names.
  recipe.bindings.control = structuredClone(recipe.bindings.evaluator);
  const policy = join(root, 'policy.ts');
  await writeFile(
    policy,
    (await readFile(policy, 'utf8'))
      .replace(
        "evaluator: 'contract.agentbench',",
        "control: 'contract.agentbench', evaluator: 'contract.agentbench',",
      )
      .replace(
        'const baseline = await measure(ctx.application.initialCandidate);',
        "const baseline = {candidateRef:ctx.application.initialCandidate, ...await ctx.invoke('control',{candidateRef:ctx.application.initialCandidate, taskIds:['prompt-check']})};",
      ),
  );
  sample.calls[0].binding = 'control';

  recipe.policy.config.maxRounds = 1;
  const config = {
    metric: 'recall',
    direction: 'maximize',
    minRelativeImprovement: 0.03,
    constraints: [{ metric: 'precision', min: 0.98 }],
  };
  recipe.bindings.selector.config = config;
  const cases = [
    ['exactly three percent', 0.99, 0.515, false],
    ['below cutoff', 0.99, 0.51, false],
    ['at precision floor', 0.98, 0.52, true],
    ['ineligible high recall', 0.97, 1, false],
    ['tie', 1, 0.5, false],
  ].map(([name, precision, recall, wins]) => {
    const example = structuredClone(sample);
    example.name = name;
    example.calls[0].metrics = { precision: 1, recall: 0.5 };
    example.calls[2].metrics = { precision, recall };
    example.calls.reverse();
    if (!wins)
      example.expect = { candidateRef: 'original', measurementRef: 'before' };
    return example;
  });
  await writeFile(recipePath, JSON.stringify(recipe));
  await writeFile(file, JSON.stringify({ cases }));
  assert.equal((await check()).length, 5);
  for (const [metric, threshold, failing] of [
    ['recall', 0, 'exactly three percent'],
    ['precision', 0.03, 'at precision floor'],
  ]) {
    config.metric = metric;
    config.minRelativeImprovement = threshold;
    await writeFile(recipePath, JSON.stringify(recipe));
    await assert.rejects(check(), new RegExp(failing));
  }
  config.metric = 'recall';
  await writeFile(recipePath, JSON.stringify(recipe));
  const unused = structuredClone(sample.calls[0]);
  unused.input.candidateRef = 'untried';
  cases[0].calls.push(unused);
  await writeFile(file, JSON.stringify({ cases }));
  await assert.rejects(check(), (error) =>
    /Missing required measurement/.test(error.cause?.message),
  );
  cases[0].calls.pop();
  cases[0].calls.push({
    binding: 'selector',
    input: {
      incumbentMeasurementRef: 'before',
      candidateMeasurementRef: 'after',
    },
    output: { accepted: true },
  });
  await writeFile(file, JSON.stringify({ cases }));
  await assert.rejects(check(), (error) =>
    /Omit selector replies/.test(error.cause?.message),
  );
});

test('adaptive and reliability examples resume within their caps and compare trajectories only for volatile runs', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-repeats-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({
      name: 'arsi',
      type: 'module',
      exports: { './policy': './sdk.ts' },
    }),
  );
  await cp('src/contracts/typescript-policy.ts', join(root, 'sdk.ts'));
  for (const name of ['adaptive-repeats', 'reliability-guided-search']) {
    const file = join(root, name + '.ts');
    await cp(
      'skills/arsi/examples/policies/harness/' + name + '/policy.ts',
      file,
    );
    const { declaration } = compileTypescript(await readFile(file, 'utf8'));
    const { default: policy } = await import(pathToFileURL(file).href);
    const reliability = name.startsWith('reliability');
    for (const scenario of ['stable', 'volatile', 'ineligible']) {
      const volatile = scenario !== 'stable';
      const blocked = scenario === 'ineligible';
      let evaluations = 0,
        diagnoses = 0,
        proposals = 0;
      const ctx = {
        config: {
          ...policy.config,
          goal: 'Improve',
          ...(reliability
            ? {
                dataset: { trainTaskIds: ['dev'] },
                minRange: 0.1,
                itemMetric: 'score',
              }
            : { tasks: 'dev' }),
          rounds: 1,
          maxPairs: 3,
        },
        application: { initialCandidate: 'base' },
        checkpoint: (step, state) => ({ step, state: structuredClone(state) }),
        async invoke(binding, input) {
          if (binding === 'evaluator') {
            assert.deepEqual(input.taskIds, ['dev']);
            return { measurementRef: 'm' + ++evaluations };
          }
          if (binding === 'verifier') {
            diagnoses++;
            const first = diagnoses === 1;
            const refs = first ? ['m1'] : volatile ? ['m2'] : ['m2', 'm3'];
            assert.deepEqual(input.subject, {
              candidateRef: 'base',
              measurementRefs: refs,
            });
            if (!first && volatile) {
              assert.deepEqual(input.comparisons?.previous, {
                candidateRef: 'base',
                measurementRefs: ['m1'],
              });
            } else {
              assert.equal(input.comparisons, undefined);
            }
            return {
              trainingAnalysis: {
                evidenceRefs: input.comparisons ? [...refs, 'm1'] : refs,
              },
            };
          }
          if (binding === 'proposer') {
            proposals++;
            assert.equal(!!input.observations?.trainingAnalysis, reliability);
            return { status: 'created', candidateRef: 'edit' };
          }
          assert.equal(binding, 'selector');
          const n = input.candidateMeasurementRefs?.length ?? 0;
          const incumbent = {
            mean: 0.5,
            range: volatile ? 0.4 : 0,
            bestMeasurementRef: 'm1',
            worstMeasurementRef: 'm2',
          };
          if (blocked && n)
            return {
              accepted: false,
              candidateFeasible: false,
              candidateValue: null,
              statistics: { incumbent, paired: null },
            };
          const paired = { wins: n, losses: 0, meanDifference: 0.1 };
          return {
            accepted: true,
            candidateFeasible: true,
            candidateValue: 0.6,
            measurementRef: input.candidateMeasurementRefs?.[0] ?? 'm1',
            selectedCandidateRef: 'edit',
            statistics: { incumbent, paired },
            items: [{ itemId: 'dev', incumbent, paired }],
          };
        },
      };
      let result;
      for (let step = 0; step < 12; step++) {
        result = await policy.run(ctx, result?.state);
        if (!result.step) break;
        assert.ok(declaration.state_schema);
      }
      assert.equal(result.candidateRef, blocked ? 'base' : 'edit');
      assert.equal(result.decision, 'development-only');
      assert.equal(proposals, 1);
      assert.equal(diagnoses, reliability ? 2 : 0);
      assert.equal(
        evaluations,
        volatile ? (reliability ? 7 : blocked ? 5 : 9) : 5,
      );
    }
  }
});
