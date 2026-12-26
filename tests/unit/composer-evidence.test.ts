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

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { RuntimeContext, type JsonObject } from '../../src/contracts/index.js';
import { indexHarnessEvidence } from '../../src/plugins/shared/evaluator-adapter/evidence-index.js';
import type { EvidenceApi } from '../../src/plugins/shared/evaluator-adapter/evidence-sdk.js';
import { prepareHarnessEvidence } from '../../src/runtime/manager/harness-evidence.js';
import { FileArtifacts } from '../../src/runtime/storage/index.js';
import { canonical, object } from '../../src/shared/json.js';

const unused = async (): Promise<never> => {
  throw new Error('unexpected service');
};

async function fixture(t: TestContext) {
  const dataDirectory = await realpath(
    await mkdtemp(join(tmpdir(), 'arsi-compose-')),
  );
  t.after(() => rm(dataDirectory, { recursive: true, force: true }));
  const experimentId = 'compose';
  const input: JsonObject = {
    parent: 'original',
    evidenceRefs: ['measurement-base'],
  };
  const calls: Record<string, JsonObject> = {
    editing: {
      pluginId: 'proposer.agent',
      status: 'running',
      experimentId,
      bindingId: 'composer',
      input,
    },
  };
  const measurements: Record<string, JsonObject> = {};
  const context = new RuntimeContext().extend({
    dataDirectory,
    experimentId,
    callId: 'editing',
    bindingId: 'composer',
    artifacts: new FileArtifacts(dataDirectory),
    signal: new AbortController().signal,
    readMeasurement: async (ref: string) => measurements[ref],
    facts: {
      read: async (_kind: string, id: string) => calls[id],
      write: unused,
      list: unused,
    },
  });
  const prompt = 'Find a path. ' + 'x'.repeat(430) + ' Check independently.';
  const details: Record<string, JsonObject> = {};
  const sdk: EvidenceApi = {
    async openHarnessEvidence(options) {
      const runId = basename(options.directory);
      assert.ok(!options.fields.includes('verification'));
      assert.ok(!options.fields.includes('configuration'));
      return {
        runId,
        snapshot: 'frozen',
        async getAttempt(key) {
          return {
            key,
            snapshot: 'frozen',
            committed: true,
            selected: true,
            ...details[runId],
          };
        },
        listAttempts: unused,
        readSteps: unused,
        readEvidence: unused,
      };
    },
    compareHarnessRuns: unused,
  };
  const taskIds = ['task'];
  async function add(
    step: string,
    id: string,
    tokens: number,
    count: number,
    complete = true,
  ) {
    const candidateRef = id === 'base' ? 'original' : 'candidate-' + id;
    const ref = 'measurement-' + id;
    const directory = join(
      dataDirectory,
      'experiments',
      experimentId,
      'traces',
      id,
    );
    const runDirectory = join(directory, 'sdk', id);
    await mkdir(runDirectory, { recursive: true });
    const run = { runId: id, units: [{ id: 'task' }] };
    const extensions = await indexHarnessEvidence(
      context.extend({ directory }),
      { runDirectory },
      run,
      candidateRef,
      taskIds,
      [
        {
          key: { taskId: 'task', attemptId: 'selected' },
          accounting: { complete },
          solve: { usage: { totalTokens: tokens } },
        },
      ],
      sdk,
    );
    calls[id] = {
      experimentId,
      pluginId: 'evaluator.agentbench',
      status: 'succeeded',
      path: 'steps/probes/' + step,
      input: { candidateRef, taskIds },
      output: { measurementRef: ref },
    };
    measurements[ref] = {
      experimentId,
      candidateRef,
      ref,
      callId: id,
      comparisonKey: 'same',
      status: 'succeeded',
      evaluator: { pluginId: 'evaluator.agentbench' },
      extensions,
      profile: {
        artifactRef: await context.artifacts.putJson({
          actualTaskIds: taskIds,
          run,
        }),
      },
    };
    details[id] = {
      assessment: { score: 0 },
      task: { inputs: [{ prompt, solution: 'secret' }] },
      performance: { data: { count: count + 1 } },
      behavior: {
        status: 'ok',
        data: {
          complete,
          tools: [{ name: 'bash', calls: count, failures: 0 }],
        },
      },
      deliverables: { items: [{ stage: 'verify', path: 'secret' }] },
    };
    return { candidateRef, measurementRef: ref };
  }
  await add('execute_base', 'base', 100, 1);
  const inv = await add('execute_inv', 'first', 90, 1);
  const dom = await add('execute_dom', 'second', 140, 2);
  input.sources = [dom, inv];
  async function prepare(budget = 4096) {
    const result = await prepareHarnessEvidence(
      context.extend({
        scope: {
          id: 'composer',
          signal: context.signal,
          limits: { evidenceBytes: budget },
        },
      }),
      {
        mode: 'compact',
        focus: 'quality',
        view: 'execution',
        agentRef: 'agent',
        textOnly: false,
      },
      { policy: 'policy.harness2', config: { dataset: { taskIds } } },
      sdk,
    );
    assert.ok(result);
    const { summary } = result;
    assert.ok(Buffer.byteLength(canonical(summary)) <= budget);
    assert.doesNotMatch(
      canonical(summary),
      /secret|assessment|verification|score/,
    );
    assert.ok(Array.isArray(summary.sample));
    return { summary, sample: summary.sample.map((x) => object(x)) };
  }
  return {
    prepare,
    measurements,
    details,
    calls,
    add,
    prompt,
    input,
    dom,
    inv,
  };
}

test('Composer matches receipt roles to source directories even if DOM arrives first or a file source has no measurements', async (t) => {
  const f = await fixture(t);
  f.input.sources = [f.dom, { candidateRef: 'other' }, f.inv];
  const { sample, summary } = await f.prepare();
  assert.deepEqual(
    sample.map((c) => [c.role, c.path, c.knownTokens]),
    [
      ['Base', 'candidate/', 100],
      ['DOM', 'sources/0/', 140],
      ['INV', 'sources/2/', 90],
    ],
  );
  assert.deepEqual(sample[1].deltaFromBase, {
    id: sample[0].id,
    toolCalls: 1,
    requests: 1,
    knownTokens: 40,
  });
  assert.equal(object(sample[2].deltaFromBase).knownTokens, -10);
  assert.equal(object(summary.sharedTask).prompt, f.prompt);
  assert.equal(sample[2].listedDeliverables, 0);
  assert.ok(sample.every((c) => !c.task));
  f.calls.first.path = 'steps/other';
  assert.equal((await f.prepare()).sample[2].role, 'source');
  f.input.sources = [f.inv, f.inv];
  await assert.rejects(f.prepare(), /Denied/);
  f.input.sources = [f.inv];
  f.input.evidenceRefs = [f.inv.measurementRef];
  await assert.rejects(f.prepare(), /Denied/);
});

test('Composer excludes mismatched or partial differences and preserves the end of distinct long instructions', async (t) => {
  const f = await fixture(t);
  f.details.second.task = {
    inputs: [{ prompt: '任务'.repeat(800) + ' Final check.' }],
  };
  f.details.first.task = {
    inputs: [{ prompt: '任务'.repeat(800) + ' Other check.' }],
  };
  const { sample, summary } = await f.prepare();
  assert.equal(summary.sharedTask, undefined);
  assert.ok(sample.every((c) => !c.deltaFromBase));
  assert.match(String(object(sample[1].task).prompt), /Final check\.$/);
  assert.match(String(object(sample[2].task).prompt), /Other check\.$/);
  f.measurements['measurement-first'].comparisonKey = 'different';
  const partial = await f.add('execute_dom', 'partial', 55, 0, false);
  f.details.first.task = f.details.base.task;
  delete f.details.partial.deliverables;
  f.input.sources = [f.inv, partial];
  const current = (await f.prepare()).sample;
  assert.equal(current[1].deltaFromBase, undefined);
  assert.deepEqual(current[2].deltaFromBase, {
    id: current[0].id,
    requests: -1,
  });
  assert.equal(current[2].listedDeliverables, undefined);
});

test('Composer compares long public prompts before clipping their shared excerpt', async (t) => {
  const f = await fixture(t);
  const task = (word: string) => ({
    inputs: [
      { prompt: 'Start' + 'a'.repeat(900) + word + 'b'.repeat(900) + 'End' },
    ],
  });
  for (const id of ['base', 'first', 'second']) f.details[id].task = task('x');
  const { summary, sample } = await f.prepare();
  const shared = object(summary.sharedTask);
  assert.equal(shared.truncated, true);
  assert.match(String(shared.prompt), /^Start.*….*End$/su);
  assert.ok(sample.every((c) => !c.task));
  f.details.first.task = task('y');
  const distinct = await f.prepare();
  assert.equal(distinct.summary.sharedTask, undefined);
  assert.equal(
    distinct.sample.find((c) => c.role === 'INV')?.deltaFromBase,
    undefined,
  );
  f.details.first.task = { ...task('x'), status: 'partial' };
  assert.equal((await f.prepare()).summary.sharedTask, undefined);
});

test('Composer reserves a representative for each arm when several INV probes precede DOM', async (t) => {
  const f = await fixture(t);
  f.input.sources = [
    f.inv,
    await f.add('execute_inv', 'i2', 88, 1),
    await f.add('execute_inv', 'i3', 81, 1),
    f.dom,
  ];
  const { sample } = await f.prepare();
  assert.equal(sample.length, 4);
  const dom = sample.find((c) => c.role === 'DOM');
  assert.equal(dom?.path, 'sources/3/');
  assert.equal(dom?.id, 'c5');
});

test('a bounded Composer view never names a missing sample or exposes grading information', async (t) => {
  const f = await fixture(t);
  const { summary } = await f.prepare();
  f.details.base.assessment = { score: 1, passed: true };
  f.details.first.deliverables = { items: [] };
  assert.deepEqual((await f.prepare()).summary, summary);
  for (const budget of [200, 512, 768, 1024, 1536]) {
    const view = await f.prepare(budget);
    const ids = view.sample.map((c) => c.id);
    if (view.summary.sharedTask)
      assert.deepEqual(object(view.summary.sharedTask).ids, ids);
    for (const c of view.sample)
      if (c.deltaFromBase) assert.ok(ids.includes(object(c.deltaFromBase).id));
  }
});
