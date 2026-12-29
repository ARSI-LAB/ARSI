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
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { parse, stringify } from 'yaml';
import { digest, object, string } from '../../src/shared/json.js';
import { judge, protocol } from '../helpers/official-evaluation.js';
import { managerFixture } from '../helpers/manager-fixture.js';
import { ExperimentStore } from '../../src/runtime/storage/experiments.js';
import { ExperimentRecords } from '../../src/runtime/storage/experiment-records.js';
import { OfficialEvaluation } from '../../src/runtime/manager/official-evaluation.js';
import {
  parseFileTree,
  reflectionContract,
  type JsonObject,
} from '../../src/contracts/index.js';

async function runFixture(
  t: { after(fn: () => Promise<void>): void },
  options: {
    scores?: number[];
    mutate?: Parameters<typeof judge>[2];
    interval?: number;
    feedback?: boolean;
    disabled?: boolean;
    noSelection?: boolean;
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
        : options.noSelection
          ? { score: 1 }
          : { candidateRef: submitted, score: 1 };
    },
    {
      plugins: [judge(calls, options.scores, options.mutate)],
      bindings: { business: { plugin: 'reference.judge', config: {} } },
      policy: {
        body: 'const result=await ctx.invoke("driver",{});return {...result,feedback:await ctx.facts.list("acceptance")}',
      },
      budget: { operations: options.budget ?? 20 },
    },
  );
  t.after(f.dispose);
  const file = join(f.manager.rootDirectory, 'recipe.yaml');
  const p = protocol();
  if (options.interval) p.schedule = { every: options.interval };
  if (options.feedback) p.feedback = ['score'];
  p.coverage.repeats = options.repeats ?? 1;
  await writeFile(
    file,
    stringify({
      ...object(parse(await readFile(file, 'utf8'))),
      ...(options.disabled ? {} : { evaluationProtocol: p }),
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
test('final acceptance is independent of search, even with the same grader registered for business use', async (t) => {
  for (const disabled of [true, false]) {
    const f = await runFixture(t, { disabled, scores: [0.1, 0.2] });
    const result = await f.run();
    assert.equal(result.status, 'succeeded');
    assert.deepEqual(result.output, {
      candidateRef: f.submitted,
      score: 1,
      feedback: [],
    });
    assert.deepEqual(f.calls, disabled ? [] : [['v1', 'v2'], ['h1']]);
    if (disabled) {
      assert.equal(result.official, undefined);
      continue;
    }
    const verified = object(result.official);
    assert.equal(verified.status, 'succeeded');
    assert.equal(verified.candidateRef, f.submitted);
    assert.equal(verified.score, (0.1 + 0.2) / 2);
    assert.equal(verified.testScore, 0.1);
    assert.equal(verified.incumbentRef, undefined);
  }
});
test('Acceptance restores its own scoring files and keeps the original protocol after the source is deleted', async (t) => {
  let interrupted = false;
  let dataset: string | undefined;
  const calls: string[][] = [];
  const grader = judge(calls);
  const seen: string[] = [];
  const f = await managerFixture(
    async (ctx) => {
      if (!interrupted) {
        interrupted = true;
        throw new Error('Stopped before acceptance');
      }
      return {
        candidateRef: string(
          (await ctx.applicationMetadata()).initialCandidateRef,
        ),
      };
    },
    {
      plugins: [
        {
          ...grader,
          configSchema: {
            type: 'object',
            properties: {
              rubric: { type: 'string', 'x-rsi-path': 'local-file' },
            },
          },
          evaluationResources(config) {
            const source = string(object(config.dataset).source);
            return [
              {
                pointer: '/dataset/source',
                kind: 'directory',
                reference:
                  source === 'adapter-source' ? string(dataset) : source,
              },
            ];
          },
          async create(config, ctx) {
            const source = string(object(config.dataset).source);
            seen.push(
              await readFile(string(config.rubric), 'utf8'),
              await readFile(join(source, 'hidden.txt'), 'utf8'),
            );
            return grader.create(config, ctx);
          },
        },
      ],
    },
  );
  t.after(f.dispose);
  const root = f.manager.rootDirectory;
  const file = join(root, 'recipe.yaml');
  dataset = join(root, 'answers');
  const rubric = join(root, 'rubric.txt');
  await mkdir(dataset);
  await writeFile(join(dataset, 'hidden.txt'), 'hidden answers');
  await writeFile(rubric, 'locked rubric');
  const p = protocol();
  p.evaluator.config = { rubric, dataset: { source: 'adapter-source' } };
  await writeFile(
    file,
    stringify({
      ...object(parse(await readFile(file, 'utf8'))),
      evaluationProtocol: p,
    }),
  );
  await assert.rejects(f.run(), /Stopped before acceptance/);
  await f.manager.exportStrategy('test', join(root, 'export'));
  await assert.rejects(readFile(join(root, 'export', 'rubric.txt')), {
    code: 'ENOENT',
  });
  await assert.rejects(
    readFile(join(root, 'export', 'answers', 'hidden.txt')),
    { code: 'ENOENT' },
  );
  await rm(dataset, { recursive: true });
  dataset = undefined;
  await rm(rubric);
  const locked = await f.manager.records('test').read('definitions', 'test');
  await writeFile(string(object(locked.graderConfig).rubric), 'tampered');
  await assert.rejects(
    f.manager.run(file, { id: 'test', resume: true }),
    /Locked resource contents differ/,
  );
  assert.deepEqual(calls, []);
  await rm(join(f.manager.directory, 'experiments', 'test', 'resources'), {
    recursive: true,
    force: true,
  });
  const result = await f.manager.run(file, { id: 'test', resume: true });
  assert.equal(object(result.official).status, 'succeeded');
  assert.equal(object(result.official).protocolDigest, digest(p));
  assert.deepEqual(seen.slice(0, 2), ['locked rubric', 'hidden answers']);
  assert.deepEqual(calls, [['v1', 'v2'], ['h1']]);
});

test('Acceptance rejects changes to a scoring file during grading and never writes to its original', async (t) => {
  const grader = judge([]);
  const f = await managerFixture(
    async (ctx) => ({
      candidateRef: string(
        (await ctx.applicationMetadata()).initialCandidateRef,
      ),
    }),
    {
      plugins: [
        {
          ...grader,
          configSchema: {
            type: 'object',
            properties: {
              rubric: { type: 'string', 'x-rsi-path': 'local-file' },
            },
          },
          async create(config, ctx) {
            await writeFile(string(config.rubric), 'changed');
            return grader.create(config, ctx);
          },
        },
      ],
    },
  );
  t.after(f.dispose);
  const root = f.manager.rootDirectory;
  const file = join(root, 'recipe.yaml');
  const rubric = join(root, 'score.txt');
  await writeFile(rubric, 'original');
  const p = protocol();
  p.evaluator.config = { rubric };
  await writeFile(
    file,
    stringify({
      ...object(parse(await readFile(file, 'utf8'))),
      evaluationProtocol: p,
    }),
  );
  const result = await f.run();
  assert.equal(object(result.official).status, 'failed');
  assert.match(
    JSON.stringify(result.official),
    /scoring resources changed during dispatch/,
  );
  assert.equal(await readFile(rubric, 'utf8'), 'original');
});

test('missing selections, invalid candidate IDs and exhausted assessment budgets leave Policy outputs intact', async (t) => {
  for (const options of [
    { noSelection: true },
    { forged: true },
    { budget: 2 },
  ]) {
    const f = await runFixture(t, options);
    const result = await f.run();
    assert.equal(result.status, 'succeeded');
    const output = object(result.output),
      verified = object(result.official);
    assert.equal(
      output.candidateRef,
      options.noSelection ? undefined : options.forged ? 'fake' : f.submitted,
    );
    assert.equal(verified.status, options.noSelection ? 'not-run' : 'failed');
    assert.equal(verified.score, undefined);
    assert.equal(f.calls.length, 0);
  }
});
test('interval assessment publishes only requested validation feedback, once per assignment and repeat', async (t) => {
  const f = await runFixture(t, { interval: 2, feedback: true, repeats: 2 });
  const result = await f.run();
  assert.deepEqual(f.calls, [['v1', 'v2'], ['v1', 'v2'], ['h1'], ['h1']]);
  const feedback = object(result.output).feedback;
  assert.ok(Array.isArray(feedback));
  assert.equal(feedback.length, 1);
  assert.deepEqual(Object.keys(object(feedback[0])).sort(), ['ref', 'score']);
  assert.equal(object(feedback[0]).score, 0.75);
});
test('conflicting aggregates, missing, duplicated, misassigned or invalid item scores never become acceptance scores', async (t) => {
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
    const result = await f.run();
    assert.equal(result.status, 'succeeded');
    assert.equal(object(result.output).candidateRef, f.submitted);
    assert.equal(object(result.official).status, 'failed');
    assert.equal(object(result.official).score, undefined);
  }
});
test('restored reports verify the protocol lock, original calls, item evidence and aggregate', async (t) => {
  const f = await runFixture(t);
  await f.run();
  const store = new ExperimentStore(f.manager.directory).forExperiment('test');
  const saved = await store.read('official', 'test');
  const restore = (lock: string) =>
    new OfficialEvaluation({
      lock,
      protocol: protocol(),
      records: new ExperimentRecords('test', store),
      artifacts: store.artifacts,
      async invoke() {
        throw new Error('must not repeat');
      },
    });
  const lock = string(saved.lock);
  const recovered = restore(lock);
  await recovered.restore();
  await recovered.assess({ candidateRef: f.submitted });
  assert.equal(f.calls.length, 2);
  await assert.rejects(restore('another-lock').restore(), /protocol state/);
  const { digest: _ref, ...state } = saved;
  assert.ok(Array.isArray(state.reports));
  object(state.reports[0]).score = 0.123;
  await store.write('official', 'test', { ...state, digest: digest(state) });
  await assert.rejects(restore(lock).restore(), /conflicts/);
});

test('replacing a business evaluator leaves the assessment implementation and hidden tasks fixed', async (t) => {
  for (const access of ['public', 'hidden']) {
    const official: string[][] = [],
      business: string[][] = [];
    const plugin = { ...judge(business), id: 'search.judge' };
    const f = await managerFixture(async () => ({}), {
      plugins: [judge(official), plugin],
      bindings: { evaluator: { plugin: plugin.id, config: {} } },
      policy: {
        body: `const candidateRef=ctx.application.initialCandidate;
        const business=await ctx.invoke('evaluator',{candidateRef,taskIds:['${access === 'public' ? 't1' : 'v1'}']});
        return {candidateRef,measurementRef:business.measurementRef};`,
      },
    });
    t.after(f.dispose);
    const file = join(f.manager.rootDirectory, 'recipe.yaml');
    await writeFile(
      file,
      stringify({
        ...object(parse(await readFile(file, 'utf8'))),
        evaluationProtocol: protocol(),
      }),
    );
    if (access === 'hidden') {
      await assert.rejects(f.run(), /held-out acceptance tasks/);
      assert.deepEqual(business, []);
      assert.deepEqual(official, []);
    } else {
      const result = await f.run();
      assert.deepEqual(business, [['t1']]);
      assert.deepEqual(official, [['v1', 'v2'], ['h1']]);
      assert.equal(object(result.official).status, 'succeeded');
      assert.notEqual(object(result.output).measurementRef, undefined);
      assert.ok(
        !JSON.stringify(object(result.official).reports).includes(
          string(object(result.output).measurementRef),
        ),
      );
    }
  }
});

test('changing a business Evaluator during a Session handoff preserves the locked grader and hidden tasks', async (t) => {
  const graded: string[][] = [];
  const fixture = await managerFixture(async () => ({}), {
    bindings: { evaluator: { plugin: 'reference.judge', config: {} } },
    policy: {
      body: `
      await ctx.session.run('search', () => ctx.invoke('evaluator', {
        candidateRef: ctx.application.initialCandidate, taskIds: ['t1']
      }));
      return { unreplaced: true };`,
    },
    reflection: { configFile: './reflection.yaml' },
    plugins: [
      judge(graded),
      {
        id: 'test.swap',
        contract: reflectionContract,
        configSchema: { type: 'object' },
        async create() {
          return {
            async execute(input, ctx) {
              const tools = ctx.validateResourceEdit?.development;
              assert.ok(tools);
              const original = parseFileTree(
                await ctx.artifacts.readJson(string(object(input).resourceRef)),
              );
              const tree = {
                ...original,
                files: original.files.filter(
                  (file) => !['policy.ts', 'config.json'].includes(file.path),
                ),
              };
              assert.ok(
                !original.files.some((f) =>
                  ['recipe.yaml', 'reflection.yaml'].includes(f.path),
                ),
              );
              const sources = {
                'config.json': JSON.stringify({
                  policy: {},
                  bindings: {
                    evaluator: { plugin: 'local.evaluator', config: {} },
                  },
                }),
                'policy.ts': `import { definePolicy } from 'arsi/policy';
                export default definePolicy({
                  id: 'test.policy',
                  async run(ctx) {
                    const candidateRef = ctx.application.initialCandidate;
                    const result = await ctx.invoke('evaluator', {candidateRef});
                    return {candidateRef, ...result};
                  }
                });`,
                'bindings.ts': `import { defineBindings, definePlugin } from 'arsi/policy';
                export default defineBindings({
                  evaluator: definePlugin({
                    async execute(_input, ctx) {
                      const calls = await ctx.facts.list('calls', {binding: '_official'});
                      const feedback = await ctx.facts.list('acceptance');
                      return { score: 0.97, calls, feedback };
                    }
                  })
                });`,
              };
              for (const [path, text] of Object.entries(sources))
                tree.files.push({
                  path,
                  mode: 420,
                  base64: Buffer.from(text).toString('base64'),
                });
              for (const tool of ['checkStrategy', 'submitStrategy']) {
                const { result } = await tools.run(tool, {}, tree, ctx.signal);
                assert.equal(result.ok, true, JSON.stringify(result));
              }
              return {
                status: 'no-change',
                proposal: null,
                reason: 'Submitted',
              };
            },
            async dispose() {},
          };
        },
      },
    ],
  });
  t.after(fixture.dispose);
  const root = fixture.manager.rootDirectory;
  const file = join(root, 'recipe.yaml');
  await writeFile(
    file,
    stringify({
      ...object(parse(await readFile(file, 'utf8'))),
      evaluationProtocol: { ...protocol(), schedule: { every: 1 } },
    }),
  );
  await writeFile(
    join(root, 'reflection.yaml'),
    'trigger: {on: session-completed, every: 1}\nimplementation: {ref: test.swap}\n',
  );
  const result = await fixture.run();
  const calls = await fixture.manager.records('test').list('calls');
  const official = object(result.official);
  const candidateRef = string(official.candidateRef);
  assert.deepEqual(
    result.output,
    { candidateRef, score: 0.97, calls: [], feedback: [] },
    JSON.stringify(
      await fixture.manager.records('test').list('evolution-runs'),
    ),
  );
  assert.deepEqual(graded, [['v1', 'v2'], ['t1'], ['h1']]);
  assert.equal(official.score, 0.5);
  assert.equal(official.testScore, 0.5);
  assert.equal(
    official.protocolDigest,
    digest({ ...protocol(), schedule: { every: 1 } }),
  );
  const business = calls.filter((row) => row.bindingId === 'evaluator');
  assert.equal(business.length, 2);
  assert.equal(new Set(business.map((row) => row.pluginId)).size, 2);
  assert.equal(new Set(business.map((row) => row.policyRevisionRef)).size, 2);
  const acceptance = calls.filter((row) => row.bindingId === '_official');
  assert.equal(acceptance.length, 2);
  assert.ok(acceptance.every((row) => row.pluginId === 'reference.judge'));
});
