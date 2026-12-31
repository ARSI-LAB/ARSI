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
import {
  cp,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  applicationContract,
  boardContract,
  inferencebenchContract,
  OperationRejectedError,
  proposerContract,
  RuntimeContext,
  type JsonObject,
} from '../../src/contracts/index.js';
import {
  createFileApplication,
  fileConfigProperties,
  type FileApplicationConfig,
} from '../../src/plugins/shared/file-application/files.js';
import { createBoard } from '../../src/plugins/board-shared/service.js';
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
  'experts share notes and serialize measurements. The next Session uses the revised team',
  { timeout: 90000 },
  async (t) => {
    const root = await mkdtemp(join(await realpath(tmpdir()), 'arsi-experts-'));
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

    assert.equal(original.watchdog, false);
    assert.deepEqual(original.memory?.consumers, ['standard', 'reasoning']);
    // Exercise the shipped prompts and evolution files without starting a server or model.
    const dir = join(root, 'parameter-experts');
    await cp(example, dir, { recursive: true });
    await cp(
      join(example, '../parameter-agent'),
      join(root, 'parameter-agent'),
      {
        recursive: true,
      },
    );
    const recipe = await readYaml(recipePath);
    const application = object(object(recipe.application).config);
    recipe.application = {
      plugin: 'test.engine',
      config: { target: application.target, baseline: application.baseline },
    };
    const bindings = object(recipe.bindings);
    for (const [binding, model] of [
      ['agent', 'standard'],
      ['reasoningAgent', 'reasoning'],
    ])
      bindings[binding] = { plugin: 'test.backend', config: { model } };
    bindings.evaluator = { plugin: 'test.aisbench' };

    recipe.reflection = { configFile: './reflection.yaml' };
    const constraints = object(object(bindings.selector).config).constraints;
    assert(Array.isArray(constraints));
    object(constraints[0]).prerequisite = true;
    Object.assign(object(object(recipe.policy).config), {
      maxTrials: 3,
      maxAttempts: 5,
      maxConcurrentExperts: 2,
      reviewInterval: 2,
    });
    const file = join(dir, 'recipe.yaml');
    await writeFile(file, JSON.stringify(recipe));

    registry.registerOperation({
      id: 'test.engine',
      contract: applicationContract,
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

    const posted = new AbortController();
    const measuredFirst = new AbortController();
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
                if (key === '16/8192') measuredFirst.abort();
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

    const events: string[] = [];
    registry.registerOperation(
      scriptedAgent(async (request, ctx, config) => {
        const review = await reviewMeasurements(
          request,
          ctx,
          'Check TTFT.',
          () => events.push('memory'),
        );
        if (review) return { text: string(review.text) };
        const { cwd } = request;
        const meta = object(
          JSON.parse(await readFile(join(cwd, 'context/input.json'), 'utf8')),
        );
        if (meta.evidenceIndex) {
          assert.match(request.message, /Review expert assignments/);
          const path = join(
            cwd,
            'candidate',
            dirname(string(object(meta.editConstraints).entry)),
            'config.json',
          );
          const draft = object(JSON.parse(await readFile(path, 'utf8')));
          const team = object(object(object(draft.bindings).team).config);
          if (object(team.members).review) return { text: 'Keep this roster.' };
          events.push('reflection');
          team.members = {
            review: { focus: 'Combine both settings.', model: 'reasoning' },
          };
          await writeFile(path, JSON.stringify(draft));
          for (const tool of ['checkStrategy', 'submitStrategy']) {
            const result = object(await ctx.callAgentTool(tool, {}));
            assert.equal(result.ok, true, JSON.stringify(result));
          }
          return { text: 'Combine the two prior hypotheses.' };
        }
        const { expert, model, team } = object(meta.observations);
        assert.equal(model, config.model);
        const path = join(cwd, 'candidate/tuning.json');
        const params = object(JSON.parse(await readFile(path, 'utf8')));
        const names = request.tools?.map((tool) => tool.name);
        for (const name of ['read_board', 'post_board', 'session_query'])
          assert(names?.includes(name), name);
        if (expert === 'domainA') {
          await ctx.callAgentTool('post_board', {
            content: 'Test larger batches.',
          });
          posted.abort();
          params.max_num_batched_tokens = 8192;
        } else if (expert === 'domainB') {
          if (!posted.signal.aborted)
            await once(posted.signal, 'abort', { signal: t.signal });
          const { entries } = object(await ctx.callAgentTool('read_board', {}));
          assert(Array.isArray(entries));
          assert.equal(object(entries[0]).author, 'domainA');
          assert.equal(object(entries[0]).content, 'Test larger batches.');
          events.push('board');
          if (!measuredFirst.signal.aborted)
            await once(measuredFirst.signal, 'abort', { signal: t.signal });
          params.max_num_seqs = 32;
        } else {
          assert.equal(expert, 'review');
          assert.deepEqual(Object.keys(object(team)), ['review']);
          assert.equal(model, 'reasoning');
          assert.equal(params.max_num_seqs, 32);
          params.max_num_batched_tokens = 8192;
          events.push('revised');
        }
        await writeFile(path, JSON.stringify(params));
        return { text: 'Test this configuration.' };
      }),
    );
    const result = await manager.run(file, { id: 'experts', signal: t.signal });
    assert.equal(result.status, 'succeeded');
    assert.deepEqual(measured, ['16/4096', '16/8192', '32/4096', '32/8192']);
    const out = object(result.output);
    assert.equal(out.measured, 3);
    assert.equal(out.sessions, 2);
    assert(Array.isArray(out.trials));
    assert.deepEqual(
      out.trials.map((row) => object(row).status),
      ['rejected', 'accepted', 'accepted'],
    );
    assert.equal(object(out.trials[0]).score, null);
    assert.deepEqual(events.slice(0, 4), [
      'board',
      'memory',
      'reflection',
      'revised',
    ]);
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

function roster(...ids: string[]) {
  return {
    revision: ids.join('-'),
    members: Object.fromEntries(
      ids.map((id) => [id, { focus: id, model: 'standard' }]),
    ),
  };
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

test('a fast winner yields the remaining slot to a peer with a stale proposal', async (t) => {
  const { policy } = await loadPolicy(t);
  const calls: string[] = [];
  const measured: string[] = [];
  const started = new AbortController();
  const result = object(
    await policy.execute({
      application: { initialCandidate: 'baseline' },
      config: { maxAttempts: 4, maxTrials: 3 },
      context: new RuntimeContext().extend({ signal: t.signal }),
      async checkpoint() {},
      async invoke(binding, input) {
        const data = object(input);
        if (binding === 'team') return roster('global', 'domainA', 'domainB');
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
        const { attempt, feedback, expert } = object(data.observations);
        if (attempt === 4) {
          assert.notEqual(expert, 'global');
          assert.equal(data.parent, 'winner');
          assert.equal(object(feedback).status, 'stale');
          return proposal('rebased');
        }
        if (expert === 'global') return proposal('winner');
        if (!started.signal.aborted)
          await once(started.signal, 'abort', { signal: t.signal });
        return proposal(string(expert));
      },
    }),
  );
  assert.equal(calls.length, 4);
  assert.deepEqual(measured, ['baseline', 'winner', 'rebased']);
  assert.equal(result.candidateRef, 'rebased');
  assert.equal(result.measured, 2);
  assert.equal(result.stopReason, 'max-attempts');
});
test('a proposer can only mount a declared Board', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-board-'));
  const runtime = await createRuntime({
    rootDirectory: root,
    homeDirectory: false,
  });
  t.after(async () => {
    await runtime.dispose();
    await rm(root, { recursive: true, force: true });
  });
  const recipe = await readYaml(recipePath);
  const config = object(object(object(recipe.bindings).standard).config);
  config.boardRef = 'evaluator';
  await assert.rejects(
    Recipe.fromJSON(recipe, runtime.registry, { sourcePath: recipePath }),
    /boardRef.*contract.board/,
  );
  delete config.boardRef;
  const optional = await Recipe.fromJSON(recipe, runtime.registry, {
    sourcePath: recipePath,
  });
  assert.equal(optional.bindings.standard!.config.boardRef, undefined);
  runtime.registry.registerOperation({
    id: 'test.custom-proposer',
    contract: proposerContract,
    configSchema: {
      type: 'object',
      properties: { boardRef: { type: 'string' } },
    },
    async create() {
      throw new Error('Loading a Recipe must not start a Proposer');
    },
  });
  object(recipe.bindings).standard = {
    plugin: 'test.custom-proposer',
    config: { boardRef: 'external-board' },
  };
  const custom = await Recipe.fromJSON(recipe, runtime.registry, {
    sourcePath: recipePath,
  });
  assert.equal(custom.bindings.standard!.config.boardRef, 'external-board');
});

test('shared notes are limited to successful posts in the same experiment, board and evidence view', async (t) => {
  const post = {
    experimentId: 'example',
    bindingId: 'notes',
    contractId: boardContract.id,
    status: 'succeeded',
    callId: 'first',
    finishedAt: '2026-12-01T00:00:00.000Z',
    input: {
      op: 'post',
      author: 'one',
      content: 'test',
      sequence: 1,
      view: 'training',
    },
  };
  const rows = [
    { ...post, callId: 'newest', finishedAt: '2026-12-01T00:00:05.000Z' },
    { ...post, experimentId: 'foreign' },
    { ...post, bindingId: 'other' },
    { ...post, status: 'failed' },
    { ...post, status: 'running' },
    { ...post, input: { ...post.input, view: 'execution' } },
    post,
  ];
  const ctx = new RuntimeContext().extend({
    experimentId: 'example',
    bindingId: 'notes',
    signal: t.signal,
    facts: {
      async list(kind) {
        assert.equal(kind, 'calls');
        return rows;
      },
      async read() {
        throw new Error('Unexpected read');
      },
      async write() {
        throw new Error('Unexpected write');
      },
    },
  });
  const board = await createBoard();
  const result = await board.execute(
    { op: 'read', view: 'training', sequence: 2 },
    ctx,
  );
  assert('entries' in result);
  assert.deepEqual(
    result.entries.map((entry) => entry.id),
    ['first', 'newest'],
  );
  await board.dispose();
});

test('a stalled team gets one extra review and reports failures even after a final no-change', async (t) => {
  const { policy } = await loadPolicy(t);
  for (const persistent of [false, true]) {
    const result = object(
      await policy.execute({
        application: { initialCandidate: 'baseline' },
        config: { maxAttempts: 12 },
        context: new RuntimeContext().extend({ signal: t.signal }),
        async checkpoint() {},
        async invoke(binding, input): Promise<JsonObject> {
          if (binding === 'team') return roster('global', 'domainA');
          if (binding === 'evaluator') return { measurementRef: 'm-baseline' };
          if (binding === 'selector') return selection(false, 'baseline');
          const { expert, feedback } = object(object(input).observations);
          if (expert === 'global' && (persistent || !feedback))
            throw new OperationRejectedError('invalid settings');
          return {
            status: 'no-change',
            candidateRef: 'baseline',
            diffRef: null,
            rationale: 'idle',
          };
        },
      }),
    );
    assert.equal(result.sessions, 2);
    assert.equal(result.stopReason, 'no-progress');
    assert(Array.isArray(result.trials));
    assert.equal(result.trials.length, 4);
    assert.equal(
      result.trials.filter((trial) => object(trial).status === 'failed').length,
      persistent ? 2 : 1,
    );
  }
});

test('an accepted duplicate links to the winning attempt even when the parent changed', async (t) => {
  const { policy } = await loadPolicy(t);
  const measured: string[] = [];
  const result = object(
    await policy.execute({
      context: new RuntimeContext().extend({ signal: t.signal }),
      config: { maxAttempts: 2 },
      application: { initialCandidate: 'baseline' },
      async checkpoint() {},
      async invoke(binding, input) {
        const data = object(input);
        if (binding === 'team') return roster('a', 'b');
        if (binding === 'evaluator') {
          measured.push(string(data.candidateRef));
          return { measurementRef: 'm-' + data.candidateRef };
        }
        if (binding === 'selector')
          return selection(
            data.candidateMeasurementRef !== 'm-baseline',
            'winner',
          );
        return proposal('winner');
      },
    }),
  );
  assert.deepEqual(measured, ['baseline', 'winner']);
  assert(Array.isArray(result.trials));
  const duplicate = object(result.trials[1]);
  assert.equal(duplicate.status, 'duplicate');
  assert.equal(duplicate.duplicateOf, 1);
});

test('a completed Session restores its selection and counts without repeating the baseline', async (t) => {
  const { policy } = await loadPolicy(t);
  const measured: string[] = [];
  let restore: JsonObject | undefined;
  let interrupt = true;
  const options: PolicyOptions = {
    config: { maxTrials: 2, maxAttempts: 3, reviewInterval: 1 },
    application: { initialCandidate: 'baseline' },
    context: new RuntimeContext().extend({ signal: t.signal }),
    async checkpoint(snapshot) {
      restore = structuredClone(snapshot);
    },
    async invoke(binding, input) {
      const data = object(input);
      if (binding === 'team') return roster('a');
      if (binding === 'evaluator') {
        measured.push(string(data.candidateRef));
        return { measurementRef: 'm-' + data.candidateRef };
      }
      if (binding === 'selector') {
        const ref = string(data.candidateMeasurementRef).slice(2);
        return selection(ref !== 'baseline', ref);
      }
      if (data.parent === 'baseline') return proposal('first');
      if (interrupt) throw new Error('interrupted session');
      assert.equal(data.parent, 'first');
      return proposal('second');
    },
  };
  await assert.rejects(policy.execute(options), /interrupted session/);
  assert(restore);
  interrupt = false;
  const output = object(await policy.execute({ ...options, restore }));
  assert.deepEqual(measured, ['baseline', 'first', 'second']);
  assert.equal(output.measured, 2);
  assert.equal(output.candidateRef, 'second');
});
