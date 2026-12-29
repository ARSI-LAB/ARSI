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
import { parse } from 'yaml';
import { checkPolicyCases } from '../../src/entries/cli/policy-cases.js';
import { pathToFileURL } from 'node:url';
import { compileTypescript } from '../../src/runtime/policy/typescript-compiler.js';
import { createRuntime, Recipe } from '../../src/index.js';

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
    'skills/arsi/assets/policies/harness/paired-repeats/policy.ts',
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
    await cp('skills/arsi/assets/minimal', dir, { recursive: true });
    if (name !== 'minimal')
      await cp(join('skills/arsi/assets', name), dir, { recursive: true });
    const runtime = await createRuntime({
      rootDirectory: dir,
      homeDirectory: false,
      pluginDirectories: extensions.map((entry) => join(dir, entry)),
    });
    try {
      for (const recipe of recipes)
        await t.test(recipe, async () => {
          await Recipe.load(join(dir, recipe), runtime.registry);
        });
      if (name === 'minimal') {
        await t.test(
          'scripted replies must agree with the actual selector rules and references',
          async () => {
            const file = join(dir, 'recipe-ts.yaml');
            const cases = join(dir, 'policy-cases.yaml');
            const signal = new AbortController().signal;
            const recipe = await Recipe.load(file, runtime.registry);
            const reports = await checkPolicyCases(recipe, cases, signal);
            assert.equal(reports.length, 3);
            const winner = parse(await readFile(cases, 'utf8')).cases[1];
            const temp = join(dir, 'invalid.yaml');
            const check = async (settings, reply, expected) => {
              const data = parse(await readFile(file, 'utf8'));
              Object.assign(data.bindings.selector.config, settings);
              const config = join(dir, 'scenario.yaml');
              await writeFile(config, JSON.stringify(data));
              const selected = await Recipe.load(config, runtime.registry);
              const sample = structuredClone(winner);
              Object.assign(
                sample.calls.find((c) => c.binding === 'selector').output,
                reply,
              );
              await writeFile(temp, JSON.stringify({ cases: [sample] }));
              await assert.rejects(
                checkPolicyCases(selected, temp, signal),
                (e) => expected.test(e.cause?.message),
              );
            };
            await check(
              { constraints: [{ metric: 'unreported', min: 1, max: 0 }] },
              {},
              /min exceeds max/,
            );
            await check(
              {},
              { selectedCandidateRef: 'original' },
              /selected pair/,
            );
            await check(
              { minRelativeImprovement: 0.1 },
              {
                incumbentValue: 0.5,
                candidateValue: 0.55,
                selectedValue: 0.55,
              },
              /threshold/,
            );
            await check(
              {
                constraints: [
                  { metric: 'checkPhrase', max: 1, exclusiveMax: true },
                ],
              },
              {},
              /feasibility/,
            );
          },
        );
        const file = join(dir, 'recipe-ts.yaml');
        const signal = new AbortController().signal;
        await t.test(
          'scripted grids and selected groups must agree with the real bindings',
          async () => {
            const data = parse(await readFile(file, 'utf8'));
            data.policy = { file: './sample.ts' };
            delete data.delivery;
            delete data.bindings.proposer;
            data.bindings.grid = {
              plugin: 'proposer.grid',
              config: {
                path: 'tuning.json',
                searchSpace: [
                  { name: 'a', values: [0, 1] },
                  { name: 'b', values: [true, false] },
                ],
              },
            };
            await writeFile(
              join(dir, 'sample.ts'),
              `import {definePolicy} from 'arsi/policy';
export default definePolicy({
  id:'policy.sample', require:{grid:'contract.proposer-grid',evaluator:'contract.agentbench',selector:'contract.selector-metrics'},
  async run(ctx){
    const parent=ctx.application.initialCandidate;
    const point=await ctx.invoke('grid',{parent,cursor:1});
    if(point.status==='exhausted')return {accepted:false};
    const measure=(candidateRef:string)=>ctx.invoke('evaluator',{candidateRef,taskIds:['dev']});
    const first=await measure(parent);
    const after=await measure(point.candidateRef);
    const result=await ctx.invoke('selector',{incumbentMeasurementRefs:[first.measurementRef],candidateMeasurementRefs:[after.measurementRef]});
    return {accepted:result.accepted};
  }
});`,
            );
            const config = join(dir, 'sample.yaml');
            await writeFile(config, JSON.stringify(data));
            const recipe = await Recipe.load(config, runtime.registry);
            const winner = parse(
              await readFile(join(dir, 'policy-cases.yaml'), 'utf8'),
            ).cases[1].calls.find((c) => c.binding === 'selector').output;
            const temp = join(dir, 'sample-cases.yaml');
            const replay = async (grid = {}, selector = {}) => {
              const output = {
                status: 'candidate',
                candidateRef: 'edited',
                parameters: { a: 0, b: false },
                nextCursor: 2,
                totalCandidates: 4,
                ...grid,
              };
              const exhausted = output.status === 'exhausted';
              const calls = [
                {
                  binding: 'grid',
                  input: { parent: 'original', cursor: 1 },
                  output: exhausted ? grid : output,
                },
              ];
              if (!exhausted)
                calls.push(
                  ...['original', 'edited'].map((candidateRef, i) => ({
                    binding: 'evaluator',
                    input: { candidateRef, taskIds: ['dev'] },
                    output: { measurementRef: i ? 'after' : 'before' },
                  })),
                  {
                    binding: 'selector',
                    input: {
                      incumbentMeasurementRefs: ['before'],
                      candidateMeasurementRefs: ['after'],
                    },
                    output: {
                      ...winner,
                      selectedMeasurementRefs: ['after'],
                      ...selector,
                    },
                  },
                );
              const example = {
                name: 'sample',
                initialCandidate: 'original',
                calls,
                expect: { accepted: !exhausted },
              };
              await writeFile(temp, JSON.stringify({ cases: [example] }));
              return checkPolicyCases(recipe, temp, signal);
            };
            await replay();
            const sample = join(dir, 'sample.ts');
            await writeFile(
              sample,
              (await readFile(sample, 'utf8')).replace(
                "const point=await ctx.invoke('grid',{parent,cursor:1});",
                "await ctx.invoke('grid',{parent,cursor:4}); const point=await ctx.invoke('grid',{parent,cursor:4});",
              ),
            );
            const looping = await Recipe.load(config, runtime.registry);
            const end = {
              binding: 'grid',
              input: { parent: 'original', cursor: 4 },
              output: {
                status: 'exhausted',
                nextCursor: 4,
                totalCandidates: 4,
              },
            };
            await writeFile(
              temp,
              JSON.stringify({
                cases: [
                  {
                    name: 'stalled',
                    initialCandidate: 'original',
                    calls: [end, end],
                    expect: { accepted: false },
                  },
                ],
              }),
            );
            await assert.rejects(checkPolicyCases(looping, temp, signal), (e) =>
              /repeated exhausted cursor/.test(e.cause?.message),
            );
            for (const invalid of [
              { parameters: { a: 1, b: true } },
              { nextCursor: 1 },
              { totalCandidates: 1 },
              { status: 'exhausted', nextCursor: 1, totalCandidates: 4 },
            ])
              await assert.rejects(replay(invalid), (e) =>
                /proposer.grid/.test(e.cause?.message),
              );
            for (const invalid of [
              { selectedMeasurementRefs: ['before'] },
              { selectedCandidateRef: 'original' },
              { candidateValue: -1, selectedValue: -1 },
            ])
              await assert.rejects(replay({}, invalid), (e) =>
                /selector.metric/.test(e.cause?.message),
              );
          },
        );
        await t.test(
          'a case cannot bless a development baseline for a reserved result',
          async () => {
            const testPolicy = join(dir, 'mixed.ts');
            await writeFile(
              testPolicy,
              `import {definePolicy} from 'arsi/policy';
export default definePolicy({
  id:'policy.mixed', require:{evaluator:'contract.agentbench'},
  async run(ctx){
    const candidateRef = ctx.application.initialCandidate;
    const dev = await ctx.invoke('evaluator',{candidateRef,taskIds:['dev']});
    const final = await ctx.invoke('evaluator',{candidateRef,taskIds:['reserved']});
    return {candidateRef,measurementRef:final.measurementRef,baselineMeasurementRef:dev.measurementRef};
  }
});`,
            );
            const data = parse(await readFile(file, 'utf8'));
            data.policy = { file: './mixed.ts' };
            data.bindings = { evaluator: data.bindings.evaluator };
            const config = join(dir, 'mixed.yaml');
            await writeFile(config, JSON.stringify(data));
            const recipe = await Recipe.load(config, runtime.registry);
            const temp = join(dir, 'mixed-cases.yaml');
            await writeFile(
              temp,
              JSON.stringify({
                cases: [
                  {
                    name: 'mixed',
                    initialCandidate: 'base',
                    calls: ['dev', 'reserved'].map((id) => ({
                      binding: 'evaluator',
                      input: { candidateRef: 'base', taskIds: [id] },
                      output: { measurementRef: id },
                    })),
                    expect: {
                      candidateRef: 'base',
                      measurementRef: 'reserved',
                      baselineMeasurementRef: 'dev',
                    },
                  },
                ],
              }),
            );
            await assert.rejects(
              checkPolicyCases(recipe, temp, signal),
              (error) => /different taskIds/.test(error.cause?.message),
            );
          },
        );
      }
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

test('adaptive and reliability examples resume within their caps and only diagnose volatile development runs', async (t) => {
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
      'skills/arsi/assets/policies/harness/' + name + '/policy.ts',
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
          tasks: 'dev',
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
            assert.deepEqual(input.subject, {
              candidateRef: 'base',
              measurementRefs: ['m2'],
            });
            assert.deepEqual(input.comparisons.previous, {
              candidateRef: 'base',
              measurementRefs: ['m1'],
            });
            return { trainingAnalysis: { evidenceRefs: ['m2', 'm1'] } };
          }
          if (binding === 'proposer') {
            proposals++;
            assert.equal(
              !!input.observations?.trainingAnalysis,
              reliability && volatile,
            );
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
      assert.equal(diagnoses, Number(reliability && volatile));
      assert.equal(
        evaluations,
        volatile ? (reliability ? 7 : blocked ? 5 : 9) : 5,
      );
    }
  }
});
