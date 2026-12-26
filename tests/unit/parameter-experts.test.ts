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
import { once } from 'node:events';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  inferencebenchContract,
  OperationRejectedError,
  RuntimeContext,
  type JsonObject,
} from '../../src/contracts/index.js';
import {
  createFileApplication,
  disposeFileApplication,
  fileApplicationActions,
  fileConfigProperties,
  type FileApplicationConfig,
} from '../../src/plugins/shared/file-application/files.js';
import { createRuntime } from '../../src/runtime/context.js';
import { Recipe } from '../../src/runtime/loaders/recipe.js';
import type { PolicyOptions } from '../../src/runtime/policy/index.js';
import { object, string } from '../../src/shared/json.js';
import { readYaml } from '../../src/shared/yaml.js';
import { measurementFixture } from '../helpers/manager-fixture.js';
import { reviewMeasurements, scriptedAgent } from '../helpers/memory-agent.js';

const example = resolve('examples/artifacts/inference/parameter-experts');
const recipePath = join(example, 'recipe.yaml');

test(
  'experts overlap, serialize experiments, combine results and stop after two unchanged stages',
  { timeout: 60000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'arsi-experts-'));
    const runtime = await createRuntime({
      rootDirectory: root,
      homeDirectory: false,
    });
    t.after(async () => {
      await runtime.dispose();
      await rm(root, { recursive: true, force: true });
    });
    const { registry, manager } = runtime;
    const original = await Recipe.load(recipePath, registry);
    assert.deepEqual(original.policy.checkpoints, ['baseline', 'review']);
    for (const key of ['global', 'domainA', 'domainB'])
      assert.deepEqual(original.reflection?.targets[key]?.resources, [
        '/prompt',
      ]);

    // Exercise the shipped prompts and evolution files without starting a server or model.
    const dir = join(root, 'parameter-experts');
    await cp(example, dir, { recursive: true });
    await cp(
      join(example, '../parameter-agent'),
      join(root, 'parameter-agent'),
      { recursive: true },
    );
    const recipe = await readYaml(recipePath);
    const application = object(object(recipe.application).config);
    recipe.application = {
      plugin: 'test.engine',
      config: { target: application.target, baseline: application.baseline },
    };
    const bindings = object(recipe.bindings);
    for (const [binding, model] of [
      ['agent', 'global'],
      ['agentA', 'domainA'],
      ['agentB', 'domainB'],
    ])
      bindings[binding] = { plugin: 'test.backend', config: { model } };
    bindings.evaluator = { plugin: 'test.aisbench' };
    recipe.watchdog = false;
    object(object(recipe.policy).config).stages = 5;
    const file = join(dir, 'recipe.yaml');
    await writeFile(file, JSON.stringify(recipe));

    registry.registerApplication({
      id: 'test.engine',
      actions: fileApplicationActions,
      dispose: disposeFileApplication,
      configSchema: { type: 'object', properties: fileConfigProperties },
      create: (config: FileApplicationConfig, ctx) =>
        createFileApplication(config, ctx, {
          capability: 'inference-endpoint',
          async verify(directory) {
            return object(
              JSON.parse(
                await readFile(join(directory, 'tuning.json'), 'utf8'),
              ),
            );
          },
          async acquire(_, settings) {
            return settings;
          },
          async release() {},
          async dispose() {},
        }),
    });

    // Hold A and global until the preceding expert starts measuring. Never depend on agent speed.
    const started = new AbortController();
    const testingB = new AbortController();
    const testingA = new AbortController();
    async function waitFor(event: AbortController) {
      if (!event.signal.aborted)
        await once(event.signal, 'abort', { signal: t.signal });
    }
    const measured: string[] = [];
    let busy = false;
    registry.registerOperation({
      id: 'test.aisbench',
      contract: inferencebenchContract,
      configSchema: { type: 'object' },
      async create() {
        return {
          async execute(input, ctx) {
            assert.equal(busy, false, 'the endpoint is exclusive');
            busy = true;
            const candidateRef = string(object(input).candidateRef);
            const result = await ctx.withInstance(
              candidateRef,
              'inference-endpoint',
              async (settings) => {
                const key =
                  settings.max_num_seqs + '/' + settings.max_num_batched_tokens;
                measured.push(key);
                if (key === '16/8192') testingB.abort();
                if (key === '32/4096') testingA.abort();
                const fixture = await measurementFixture(ctx);
                const metrics = object(fixture.metrics);
                const values = {
                  requestThroughput:
                    key === '32/8192'
                      ? 125
                      : key === '32/4096'
                        ? 112
                        : key === '16/8192'
                          ? 109
                          : 100,
                  ttftP90: key === '16/8192' ? 1100 : 880,
                  tpotP90: 85,
                };
                for (const [id, value] of Object.entries(values)) {
                  metrics[id] = {
                    ...object(metrics.score),
                    definitionRef: await ctx.artifacts.putJson({
                      id,
                      description: id,
                      unit: id === 'requestThroughput' ? 'requests/s' : 'ms',
                      valueKind: 'scalar',
                      version: 1,
                      aggregation: 'single point',
                      mapping: 'fixture',
                    }),
                    value: { kind: 'scalar', value },
                  };
                }
                await ctx.charge('evaluationRuns', 1);
                return {
                  measurementRef: await ctx.recordMeasurement({
                    ...fixture,
                    candidateRef,
                    comparisonKey: 'fixed-workload',
                    metrics,
                  }),
                };
              },
            );
            busy = false;
            return result;
          },
          async dispose() {},
        };
      },
    });

    const lesson = 'Measure TTFT again after changing the token budget.';
    const revision =
      'Combine the two measured settings and check the latency limits.';
    const events: string[] = [];
    const workspaces = new Set<string>();
    registry.registerOperation(
      scriptedAgent(async (request, ctx, config) => {
        const review = await reviewMeasurements(request, ctx, lesson, () =>
          events.push('memory'),
        );
        if (review) return { text: string(review.text) };
        const { cwd } = request;
        if (request.message.includes('Review expert prompts')) {
          events.push('reflection');
          await writeFile(
            join(cwd, 'candidate/resources/global/prompt'),
            revision,
          );
          return { text: 'Revise the global expert prompt.' };
        }

        assert.deepEqual(request.capture, ['candidate']);
        assert(!workspaces.has(cwd));
        workspaces.add(cwd);
        const meta = object(
          JSON.parse(await readFile(join(cwd, 'context/input.json'), 'utf8')),
        );
        const { stage, attempt, expert, feedback, recent } = object(
          meta.observations,
        );
        assert.equal(expert, config.model);
        const path = join(cwd, 'candidate/tuning.json');
        const params = object(JSON.parse(await readFile(path, 'utf8')));
        if (stage === 1) {
          if (workspaces.size === 3) started.abort();
          if (attempt === 4) {
            assert.equal(expert, 'domainB');
            assert.equal(object(feedback).status, 'rejected');
            return { text: 'No more changes.' };
          }
          if (expert === 'domainB') {
            await waitFor(started);
            params.max_num_batched_tokens = 8192;
          } else if (expert === 'domainA') {
            await waitFor(testingB);
            params.max_num_seqs = 32;
          } else {
            await waitFor(testingA);
            params.max_num_seqs = 24;
          }
        } else if (stage === 2 && expert === 'global' && Number(attempt) <= 3) {
          events.push('combine');
          assert.equal(object(feedback).status, 'stale');
          assert.equal(params.max_num_seqs, 32);
          assert(
            (await readFile(join(cwd, 'AGENTS.md'), 'utf8')).includes(revision),
          );
          assert(
            request.memory?.findings.some((entry) => entry.finding === lesson),
          );
          assert(Array.isArray(recent) && Array.isArray(meta.sources));
          const rejected = recent
            .map((r) => object(r))
            .find((r) => r.status === 'rejected');
          assert(rejected);
          const source = meta.sources
            .map((s) => object(s))
            .find((s) => s.measurementRef === rejected.measurementRef);
          assert(source && Array.isArray(source.files));
          const previous = object(
            JSON.parse(
              await readFile(join(cwd, string(source.files[0])), 'utf8'),
            ),
          );
          params.max_num_batched_tokens = previous.max_num_batched_tokens;
        } else return { text: 'No change.' };
        await writeFile(path, JSON.stringify(params));
        return { text: 'Test a scheduling hypothesis.' };
      }),
    );

    const result = await manager.run(file, { id: 'experts' });
    assert.equal(result.status, 'succeeded');
    assert.deepEqual(measured, ['16/4096', '16/8192', '32/4096', '32/8192']);
    assert.deepEqual(events, [
      'memory',
      'reflection',
      'combine',
      'memory',
      'reflection',
      'memory',
      'reflection',
      'memory',
    ]);
    const output = object(result.output);
    assert.equal(output.status, 'selected');
    assert.equal(output.stopReason, 'consecutive-no-change');
    assert.equal(output.stagesCompleted, 4);
    assert(Array.isArray(output.trials));
    const trials = output.trials.map((row) => object(row));
    for (const stage of [3, 4]) {
      const unchanged = trials.filter((row) => row.stage === stage);
      assert.equal(unchanged.length, 3);
      assert(unchanged.every((row) => row.status === 'no-change'));
    }
    const stale = trials.find((row) => row.status === 'stale');
    assert(stale && !stale.measurementRef && !stale.decisionRef);
    assert.equal(stale.score, undefined);
    const accepted = trials.filter((row) => row.status === 'accepted');
    assert.deepEqual(
      accepted.map((row) => [row.expert, row.score]),
      [
        ['domainA', 112],
        ['global', 125],
      ],
    );
    assert.equal(accepted[1].parent, accepted[0].candidateRef);
    assert.equal(output.candidateRef, accepted[1].candidateRef);
    assert.equal(output.measurementRef, accepted[1].measurementRef);
  },
);

async function loadPolicy(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'arsi-expert-policy-'));
  const runtime = await createRuntime({
    rootDirectory: root,
    homeDirectory: false,
  });
  t.after(async () => {
    await runtime.dispose();
    await rm(root, { recursive: true, force: true });
  });
  return Recipe.load(recipePath, runtime.registry);
}

function proposal(candidateRef: string) {
  return {
    status: 'created',
    candidateRef,
    diffRef: 'diff',
    rationale: 'try new limit',
  };
}

function selection(accepted: boolean, candidateRef: string) {
  const selectedCandidateRef = accepted ? candidateRef : 'baseline';
  return {
    accepted,
    candidateFeasible: accepted,
    decisionRef: 'decision',
    measurementRef: 'm-' + selectedCandidateRef,
    selectedCandidateRef,
    metric: 'speed',
    incumbentValue: 1,
    candidateValue: 2,
    selectedValue: accepted ? 2 : 1,
    reason: 'compare',
  };
}

test('queued duplicates reuse a decision across stages while failed evaluations can retry', async (t) => {
  const { policy, policyExecution } = await loadPolicy(t);
  const measured: string[] = [];
  const retrying = new AbortController();
  let selections = 0;
  const result = object(
    await policy.execute({
      policyExecution,
      application: { initialCandidate: 'baseline' },
      config: { stages: 3, attemptsPerStage: 6 },
      context: new RuntimeContext().extend({ signal: t.signal }),
      async checkpoint() {},
      async invoke(binding, input) {
        const data = object(input);
        if (binding === 'evaluator') {
          measured.push(string(data.candidateRef));
          if (measured.length === 2)
            throw new OperationRejectedError('measurement failed');
          retrying.abort();
          return { measurementRef: 'm-' + data.candidateRef };
        }
        if (binding === 'selector') {
          selections++;
          return selection(false, 'same');
        }
        // Hold both peers until the fast expert is using its second slot.
        if (binding !== 'global' && !retrying.signal.aborted)
          await once(retrying.signal, 'abort', { signal: t.signal });
        return proposal('same');
      },
    }),
  );
  assert.deepEqual(measured, ['baseline', 'same', 'same']);
  assert.equal(selections, 2);
  assert.equal(result.stopReason, 'max-stages');
  assert(Array.isArray(result.trials));
  const trials = result.trials.map((row) => object(row));
  assert.equal(trials.length, 18);
  assert.equal(
    trials.filter((row) => row.stage === 1 && row.expert === 'global').length,
    2,
  );
  assert.equal(trials[0].status, 'failed');
  assert.equal(trials[1].status, 'rejected');
  for (const trial of trials.slice(2)) {
    assert.equal(trial.status, 'duplicate');
    assert.deepEqual(trial.duplicateOf, {
      stage: 1,
      attempt: trials[1].attempt,
    });
    assert.equal(trial.measurementRef, undefined);
    assert.equal(trial.decisionRef, undefined);
  }
});

test('a fast winner yields the remaining slot to a peer with a stale proposal', async (t) => {
  const { policy, policyExecution } = await loadPolicy(t);
  const calls: string[] = [];
  const measured: string[] = [];
  const started = new AbortController();
  const result = object(
    await policy.execute({
      policyExecution,
      application: { initialCandidate: 'baseline' },
      config: { stages: 1, attemptsPerStage: 4 },
      context: new RuntimeContext().extend({ signal: t.signal }),
      async checkpoint() {},
      async invoke(binding, input) {
        const data = object(input);
        if (binding === 'evaluator') {
          measured.push(string(data.candidateRef));
          if (data.candidateRef === 'winner') started.abort();
          return { measurementRef: 'm-' + data.candidateRef };
        }
        if (binding === 'selector') {
          const ref = string(data.candidateMeasurementRef).slice(2);
          return selection(ref !== 'baseline', ref);
        }
        calls.push(binding);
        const { attempt, feedback } = object(data.observations);
        if (attempt === 4) {
          assert.notEqual(binding, 'global');
          assert.equal(data.parent, 'winner');
          assert.equal(object(feedback).status, 'stale');
          return proposal('rebased');
        }
        if (binding === 'global') return proposal('winner');
        if (!started.signal.aborted)
          await once(started.signal, 'abort', { signal: t.signal });
        return proposal(binding);
      },
    }),
  );
  assert.equal(calls.length, 4);
  assert.deepEqual(measured, ['baseline', 'winner', 'rebased']);
  assert.equal(result.candidateRef, 'rebased');
});

test('single expert resumes at selection and carries no-change and rejected attempts across stages', async (t) => {
  const { policy, policyExecution } = await loadPolicy(t);
  let last: JsonObject | undefined;
  const calls: string[] = [];
  let interrupt = true;
  const options: PolicyOptions = {
    policyExecution,
    application: { initialCandidate: 'baseline' },
    config: { experts: ['global'], stages: 3, attemptsPerStage: 2 },
    context: new RuntimeContext().extend({ signal: t.signal }),
    async checkpoint(snapshot) {
      last = snapshot;
    },
    async invoke(binding, input): Promise<JsonObject> {
      const data = object(input);
      calls.push(binding);
      if (binding === 'evaluator')
        return { measurementRef: 'm-' + data.candidateRef };
      if (binding === 'selector') {
        const accepted = data.candidateMeasurementRef === 'm-candidate';
        if (accepted && interrupt)
          throw new Error('interrupted before selection');
        return selection(accepted, 'candidate');
      }
      assert.equal(binding, 'global');
      const { stage, attempt, feedback } = object(data.observations);
      if (stage === 1) throw new OperationRejectedError('invalid change');
      if (stage === 3 && attempt === 1) {
        assert.equal(object(feedback).status, 'no-change');
        return proposal('candidate');
      }
      assert.equal(
        object(feedback).status,
        stage === 2 ? 'failed' : 'accepted',
      );
      assert.equal(data.parent, stage === 2 ? 'baseline' : 'candidate');
      return {
        status: 'no-change',
        candidateRef: data.parent,
        diffRef: null,
        rationale: 'nothing more',
      };
    },
  };
  await assert.rejects(
    policy.execute({ ...options, config: { attemptsPerStage: 2 } }),
    /attemptsPerStage/,
  );
  await assert.rejects(
    policy.execute({ ...options, config: { experts: ['global', 'global'] } }),
    /experts/,
  );
  assert.deepEqual(calls, []);
  await assert.rejects(policy.execute(options), /interrupted before selection/);
  assert(last);
  assert.deepEqual(calls, [
    'evaluator',
    'selector',
    'global',
    'global',
    'global',
    'evaluator',
    'selector',
  ]);
  const prior = calls.length;
  interrupt = false;
  const output = object(await policy.execute({ ...options, restore: last }));
  assert.deepEqual(calls.slice(prior), ['selector', 'global']);
  assert.equal(output.candidateRef, 'candidate');
  assert.equal(output.stopReason, 'max-stages');
  assert(Array.isArray(output.trials));
  assert.deepEqual(
    output.trials.map((row) => object(row).status),
    ['failed', 'no-change', 'accepted', 'no-change'],
  );
});
