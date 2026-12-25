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
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  agentContract,
  inferencebenchContract,
  type JsonObject,
} from '../../src/contracts/index.js';
import { createRuntime } from '../../src/runtime/context.js';
import {
  createFileApplication,
  disposeFileApplication,
  fileApplicationActions,
  type FileApplicationConfig,
} from '../../src/plugins/shared/file-application/files.js';
import { object, string } from '../../src/shared/json.js';
import { measurementFixture } from '../helpers/manager-fixture.js';

test('Manager runs the Agent Policy with direct evaluation, bounded search, and no search after a failed baseline', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-parameter-agent-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtime = await createRuntime({
    rootDirectory: root,
    homeDirectory: false,
  });
  const launches: number[] = [];
  const benchmarks: number[] = [];
  const releases: (number | null)[] = [];
  const candidateParents = new Map<string, string | null>();
  let modelCalls = 0;
  let interruptSecondCommit = false;
  const recoveredVerifications: number[] = [];
  runtime.registry.registerApplication({
    id: 'test.parameter-application',
    actions: fileApplicationActions,
    dispose: disposeFileApplication,
    configSchema: { type: 'object' },
    create: (config: FileApplicationConfig, services) =>
      createFileApplication(config, services, {
        capability: 'inference-endpoint',
        async describeTarget() {
          return { parameterCatalog: { max_num_seqs: { kind: 'integer' } } };
        },
        async verify(directory, context) {
          const contents = await readFile(
            join(directory, 'tuning.json'),
            'utf8',
          );
          const config = object(JSON.parse(contents));
          if (context.experimentId === 'recover-batch') {
            recoveredVerifications.push(Number(config.max_num_seqs));
            if (
              interruptSecondCommit &&
              contents.startsWith('{ ') &&
              (await context.facts.list('calls')).some(
                (receipt) =>
                  receipt.callId === context.callId &&
                  object(receipt.input).action === 'commit',
              )
            ) {
              interruptSecondCommit = false;
              throw new Error('interrupted while verifying candidate 02');
            }
          }
          return config;
        },
        async acquire(_directory, config) {
          const size = Number(config.max_num_seqs);
          launches.push(size);
          if (size === 32) throw new Error('NPU memory pressure');
          return { size };
        },
        async release(instance) {
          releases.push(
            instance.execution ? Number(object(instance.execution).size) : null,
          );
        },
        async dispose() {},
      }),
  });
  runtime.registry.registerOperation({
    id: 'test.parameter-evaluator',
    contract: inferencebenchContract,
    configSchema: { type: 'object' },
    async create() {
      return {
        async execute(input, context) {
          const candidateRef = string(object(input).candidateRef);
          return context.withInstance(
            candidateRef,
            'inference-endpoint',
            async (execution) => {
              const size = Number(execution.size);
              await context.charge('evaluationRuns', 1);
              benchmarks.push(size);
              const measurement = await measurementFixture(context);
              const existingMetric = object(object(measurement.metrics).score);
              const definitionRef = await context.artifacts.putJson({
                id: 'requestThroughput',
                description: 'Mock request throughput',
                unit: 'requests/s',
                valueKind: 'scalar',
                version: 1,
                aggregation: 'single point',
                mapping: 'fixture',
              });
              return {
                measurementRef: await context.recordMeasurement({
                  ...measurement,
                  candidateRef,
                  comparisonKey: 'fixed-workload',
                  metrics: {
                    requestThroughput: {
                      ...existingMetric,
                      definitionRef,
                      value: { kind: 'scalar', value: size },
                    },
                  },
                }),
              };
            },
          );
        },
        async dispose() {},
      };
    },
  });
  runtime.registry.registerOperation({
    id: 'test.parameter-agent',
    contract: agentContract,
    configSchema: { type: 'object' },
    async create(_config, services) {
      services.event.on('rsi/candidate-recorded', (event) => {
        candidateParents.set(event.candidateRef, event.parentRef);
      });
      return {
        async execute(input): Promise<JsonObject> {
          const cwd = string(object(input).cwd);
          modelCalls++;
          const instructions = await readFile(join(cwd, 'AGENTS.md'), 'utf8');
          const metadata = await readFile(
            join(cwd, 'context/input.json'),
            'utf8',
          );
          assert.match(metadata, /parameterCatalog/);
          const current = JSON.parse(
            await readFile(join(cwd, 'candidates/01/tuning.json'), 'utf8'),
          );
          assert.match(instructions, /Optimize the scheduler/);
          assert.match(
            await readFile(join(cwd, 'sources/0/tuning.json'), 'utf8'),
            /"max_num_seqs":8/,
          );
          assert.match(
            await readFile(join(cwd, 'roles/scheduler.md'), 'utf8'),
            /Choose a batching change/,
          );
          assert.match(
            await readFile(join(cwd, 'context/measurements.json'), 'utf8'),
            /requestThroughput/,
          );
          assert.equal(current.max_num_seqs, 8);
          assert.equal(object(JSON.parse(metadata)).maxCandidates, 3);
          assert.equal(object(input).tools, undefined);
          const alternatives = [
            ['01', '{"max_num_seqs":16}', 'Raise concurrency'],
            [
              '02',
              '{ "max_num_seqs" : 8 }\n',
              'Repeat baseline with different formatting',
            ],
            ['03', '{"max_num_seqs":12}', 'Try an intermediate value'],
          ] as const;
          await mkdir(join(cwd, 'notes'), { recursive: true });
          for (const [slot, contents, reason] of alternatives) {
            await writeFile(
              join(cwd, 'candidates', slot, 'tuning.json'),
              contents,
            );
            await writeFile(join(cwd, 'notes', slot + '.md'), reason);
          }
          return { text: 'Prepared three ranked candidates.' };
        },
        async dispose() {},
      };
    },
  });
  try {
    await mkdir(join(root, 'baseline'));
    await Promise.all([
      writeFile(join(root, 'baseline/tuning.json'), '{"max_num_seqs":32}'),
      writeFile(join(root, 'optimize.md'), 'Optimize the scheduler'),
      writeFile(join(root, 'scheduler.md'), 'Choose a batching change'),
    ]);
    const recipe = join(root, 'recipe.json');
    await writeFile(
      recipe,
      JSON.stringify({
        schemaVersion: 'rsi.recipe/v1',
        watchdog: false,
        id: 'test-parameter-agent',
        application: {
          plugin: 'test.parameter-application',
          config: {
            baseline: { directory: './baseline' },
            target: {
              schema: {
                schemaVersion: 'rsi.target/v1',
                id: 'test',
                entries: [
                  {
                    path: 'tuning.json',
                    kind: 'file',
                    description: 'Parameters',
                    changes: ['modify'],
                  },
                ],
              },
            },
          },
        },
        memory: false,
        reflection: false,
        policy: {
          id: 'policy.parameter-agent',
          config: { maxTrials: 3 },
        },
        bindings: {
          agent: { plugin: 'test.parameter-agent' },
          proposer: {
            config: {
              prompt: './optimize.md',
              evidenceView: 'training-summary',
              subagents: [
                {
                  name: 'scheduler',
                  description: 'Review scheduler settings',
                  prompt: './scheduler.md',
                },
              ],
            },
          },
          evaluator: { plugin: 'test.parameter-evaluator' },
        },
        budget: { evaluationRuns: 4, elapsedWallMs: 30000 },
      }),
    );
    await assert.rejects(
      runtime.manager.run(recipe, { id: 'bad-baseline' }),
      /NPU memory pressure/,
    );
    assert.deepEqual(launches, [32]);
    assert.deepEqual(benchmarks, []);
    assert.deepEqual(releases, [null]);
    assert.equal(modelCalls, 0);
    await writeFile(join(root, 'baseline/tuning.json'), '{"max_num_seqs":8}');
    launches.length = 0;
    releases.length = 0;

    const result = await runtime.manager.run(recipe, { id: 'tune' });
    assert.equal(result.status, 'succeeded');
    const output = object(result.output);
    assert.equal(output.status, 'selected');
    assert.equal(output.candidateFeasible, true);
    assert.equal(output.stopReason, 'max-trials');
    assert.notEqual(output.candidateRef, output.baselineCandidateRef);
    assert.deepEqual(launches, [8, 16, 8, 12]);
    assert.deepEqual(benchmarks, [8, 16, 8, 12]);
    assert.deepEqual(releases, [8, 16, 8, 12]);
    assert.equal(modelCalls, 1);
    assert.ok(Array.isArray(output.trials));
    const repeated = object(output.trials[1]);
    assert.equal(repeated.status, 'measured');
    assert.equal(repeated.accepted, false);
    assert.notEqual(repeated.candidateRef, output.baselineCandidateRef);
    assert.equal(output.candidateRef, object(output.trials[0]).candidateRef);
    for (const trial of output.trials)
      assert.equal(
        candidateParents.get(string(object(trial).candidateRef)),
        output.baselineCandidateRef,
      );

    interruptSecondCommit = true;
    await assert.rejects(
      runtime.manager.run(recipe, { id: 'recover-batch' }),
      /interrupted while verifying candidate 02/,
    );
    const firstCommit = (await runtime.manager.facts.list('calls')).find(
      (receipt) =>
        receipt.experimentId === 'recover-batch' &&
        receipt.bindingId === '_application' &&
        receipt.status === 'succeeded' &&
        object(receipt.input).action === 'commit',
    );
    assert.ok(firstCommit);
    const reusedCandidate = object(firstCommit.output).candidateRef;
    const resumed = await runtime.manager.run(recipe, {
      id: 'recover-batch',
      resume: true,
    });
    const restored = object(resumed.output).trials;
    assert.ok(Array.isArray(restored));
    assert.equal(object(restored[0]).candidateRef, reusedCandidate);
    // Initialization, baseline acquisition, preflight, commits (including one retry), and candidate acquisitions.
    assert.deepEqual(
      recoveredVerifications,
      [8, 8, 16, 8, 12, 16, 8, 8, 12, 16, 8, 12],
    );
    assert.deepEqual(benchmarks.slice(-4), [8, 16, 8, 12]);
    assert.equal(modelCalls, 2);

    const cappedRecipe = join(root, 'capped.json');
    const capped = object(JSON.parse(await readFile(recipe, 'utf8')));
    object(object(capped.policy).config).candidatesPerRound = 3;
    capped.budget = { ...object(capped.budget), evaluationRuns: 2 };
    await writeFile(cappedRecipe, JSON.stringify(capped));
    launches.length = 0;
    benchmarks.length = 0;
    releases.length = 0;
    modelCalls = 0;
    await assert.rejects(
      runtime.manager.run(cappedRecipe, { id: 'capped' }),
      /Budget exceeded: evaluationRuns/,
    );
    const stopped = await runtime.manager.get('capped');
    assert.equal(stopped.stopReason, 'budget-exhausted');
    assert.equal(stopped.budgetMetric, 'evaluationRuns');
    const partial = object(stopped.partialOutput);
    assert.equal(partial.stopReason, null);
    assert.equal(partial.status, 'selected');
    assert.ok(Array.isArray(partial.trials));
    assert.equal(partial.trials.length, 1);
    assert.equal(partial.candidateRef, object(partial.trials[0]).candidateRef);
    assert.equal(
      partial.measurementRef,
      object(partial.trials[0]).measurementRef,
    );
    assert.deepEqual(benchmarks, [8, 16]);
    assert.deepEqual(releases, launches);
  } finally {
    await runtime.dispose();
  }
});
