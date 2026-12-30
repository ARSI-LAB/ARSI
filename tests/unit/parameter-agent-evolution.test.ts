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
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import {
  applicationContract,
  agentContract,
  inferencebenchContract,
  type JsonObject,
} from '../../src/contracts/index.js';
import { createRuntime } from '../../src/runtime/context.js';
import {
  createFileApplication,
  type FileApplicationConfig,
} from '../../src/plugins/shared/file-application/files.js';
import { object, string } from '../../src/shared/json.js';
import { reviewMeasurements } from '../helpers/memory-agent.js';
import { measurementFixture } from '../helpers/manager-fixture.js';

for (const scenario of ['generic', 'scenario', 'clock rollback']) {
  const customized = scenario === 'scenario';
  test(`policy.parameter-agent delivers ${scenario} evolution resources and resumes without replay`, async (t) => {
    const skew = scenario === 'clock rollback';
    const epoch = Date.now();
    let adjusted = false;
    if (skew) t.mock.timers.enable({ apis: ['Date'], now: epoch });
    const root = await mkdtemp(
      join(await realpath(tmpdir()), 'rsi-parameter-evolution-'),
    );
    const runtime = await createRuntime({
      rootDirectory: root,
      homeDirectory: false,
    });
    t.after(async () => {
      await runtime.dispose();
      await rm(root, { recursive: true, force: true });
    });
    const revisedPrompt =
      'Revised method: distinguish graph coverage from batch capacity.';
    const reflectionGoal = customized
      ? '# Scenario reflection goal'
      : await readFile(
          'src/plugins/reflection-agent/goals/generic/prompt.md',
          'utf8',
        );
    const events: string[] = [];
    let proposals = 0;
    let memories = 0;
    let reflections = 0;
    runtime.registry.registerOperation({
      id: 'evolution.application',
      configSchema: { type: 'object' },
      contract: applicationContract,
      create: (config: FileApplicationConfig, services) =>
        createFileApplication(config, services, {
          capability: 'inference-endpoint',
          async verify(directory) {
            return object(
              JSON.parse(
                await readFile(join(directory, 'tuning.json'), 'utf8'),
              ),
            );
          },
          async acquire(_directory, parameters) {
            return parameters;
          },
          async release() {},
          async dispose() {},
        }),
    });
    runtime.registry.registerOperation({
      id: 'evolution.evaluator',
      contract: inferencebenchContract,
      configSchema: { type: 'object' },
      async create() {
        return {
          async execute(input, context) {
            const candidateRef = string(object(input).candidateRef);
            return context.withInstance(
              candidateRef,
              'inference-endpoint',
              async (parameters) => {
                if (skew && parameters.batch === 4) {
                  context.event.on('rsi/call-succeeded', (event) => {
                    if (event.bindingId === 'selector' && !adjusted) {
                      // Rewind between the final selection and its evidence capture.
                      adjusted = true;
                      t.mock.timers.setTime(epoch + 250);
                    }
                  });
                }
                events.push(`evaluate:${parameters.batch}`);
                const measurement = await measurementFixture(context);
                return {
                  measurementRef: await context.recordMeasurement({
                    ...measurement,
                    candidateRef,
                    comparisonKey: 'fixed-workload',
                    metrics: {
                      score: {
                        ...object(object(measurement.metrics).score),
                        value: { kind: 'scalar', value: parameters.batch },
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
      id: 'evolution.agent',
      contract: agentContract,
      configSchema: { type: 'object' },
      async create() {
        return {
          async execute(raw, ctx): Promise<JsonObject> {
            const request = object(raw);
            const lesson = 'Measured lesson: check graph coverage.';
            const review = await reviewMeasurements(
              request,
              ctx,
              lesson,
              (data) => {
                assert.equal('goal' in data, false);
                const experiment = object(object(data.constraints).experiment);
                assert.equal(experiment.recipe, 'parameter-evolution');
                assert.equal(experiment.description, 'Tune the batch size.');
                events.push('memory');
                if (++memories === 2)
                  throw new Error('Simulated Memory backend failure');
              },
            );
            if (review) return review;
            const cwd = string(request.cwd);
            const metadata = object(
              JSON.parse(
                await readFile(join(cwd, 'context/input.json'), 'utf8'),
              ),
            );
            const instructions = await readFile(join(cwd, 'AGENTS.md'), 'utf8');
            if (metadata.evidenceIndex) {
              reflections++;
              const message = string(request.message);
              assert.ok(message.includes(reflectionGoal.trim()));
              assert.match(instructions, /context\/runtime-api\.md/);
              const reference = await readFile(
                join(cwd, 'context/runtime-api.md'),
                'utf8',
              );
              assert.match(reference, /ctx\.safePoint\(\)/);
              assert.ok(!instructions.includes(reference.trim()));
              assert.ok(!message.includes(reference.trim()));
              assert.deepEqual(request.capture, ['candidate']);
              events.push('reflection');
              assert.equal(
                metadata.evidenceView,
                customized ? 'training-summary' : 'training',
              );
              assert.match(
                await readFile(
                  join(cwd, 'context/evolution/index.json'),
                  'utf8',
                ),
                /proposer/,
              );
              assert.ok(Array.isArray(request.tools));
              const names = request.tools.map((tool) => object(tool).name);
              for (const tool of [
                'checkStrategy',
                'diffStrategy',
                'submitStrategy',
              ])
                assert.ok(names.includes(tool), tool);
              if (reflections !== 1)
                return { text: 'No further prompt changes' };
              const entry = string(object(metadata.editConstraints).entry);
              const strategy = join(cwd, 'candidate', dirname(entry));
              const file = join(strategy, 'config.json');
              const settings = object(JSON.parse(await readFile(file, 'utf8')));
              const bindings = object(settings.bindings);
              const proposer = object((bindings.proposer ??= {}));
              object((proposer.config ??= {})).prompt = './revised.md';
              await writeFile(join(strategy, 'revised.md'), revisedPrompt);
              await writeFile(file, JSON.stringify(settings));
              for (const tool of ['checkStrategy', 'submitStrategy']) {
                const checked = object(await ctx.callAgentTool(tool, {}));
                assert.equal(checked.ok, true, JSON.stringify(checked));
              }
              return { text: 'Improve hypothesis discrimination' };
            }
            proposals++;
            if (skew && proposals === 4) t.mock.timers.tick(2000);
            events.push('propose');
            if (proposals === 1) {
              assert.match(
                instructions,
                customized
                  ? /Research supported configuration changes/
                  : /Propose configuration candidates/,
              );
              assert.equal(Object.hasOwn(metadata, 'memory'), false);
              return { text: 'Need a different supported mechanism.' };
            } else {
              assert.equal(request.memory, undefined);
              const prior = object(
                await ctx.callAgentTool('session_query', {}),
              );
              assert.ok(Array.isArray(prior.items));
              const published = object(
                await ctx.callAgentTool('global_query', {}),
              );
              assert.deepEqual(
                published.items,
                [],
                'The experiment keeps its startup version.',
              );
              const records =
                await runtime.manager.facts.list('evolution-runs');
              assert.match(
                instructions,
                /Revised method: distinguish graph coverage/,
                JSON.stringify(
                  records.map((r) => [r.kind, r.status, r.reason]),
                ),
              );
            }
            await writeFile(
              join(cwd, 'candidates/01/tuning.json'),
              JSON.stringify({ batch: proposals }),
            );
            await mkdir(join(cwd, 'notes'), { recursive: true });
            await writeFile(
              join(cwd, 'notes/01.md'),
              'Test a discriminating configuration',
            );
            return { text: 'Updated the first configuration candidate.' };
          },
          async dispose() {},
        };
      },
    });
    await mkdir(join(root, 'baseline'));
    await writeFile(join(root, 'baseline/tuning.json'), '{"batch":1}');
    await writeFile(
      join(root, 'propose.md'),
      'Research supported configuration changes.',
    );
    await mkdir(join(root, 'scene'));
    if (customized) {
      await writeFile(join(root, 'scene/reflection.md'), reflectionGoal);
      await writeFile(
        join(root, 'scene/memory.yaml'),
        JSON.stringify({
          evidence: { view: 'training-summary' },
          trigger: { on: 'session-completed', every: 1 },
          implementation: {
            config: { agentRef: 'agent' },
          },
        }),
      );
      await writeFile(
        join(root, 'scene/reflection.yaml'),
        JSON.stringify({
          trigger: { on: 'session-completed', every: 1 },
          goal: './reflection.md',
          evidence: { view: 'training-summary' },
          implementation: { config: { agentRef: 'agent' } },
        }),
      );
    }
    if (!customized)
      await writeFile(
        join(root, 'scene/reflection.yaml'),
        JSON.stringify({
          trigger: { on: 'session-completed', every: 1 },
        }),
      );
    const recipe = join(root, 'recipe.json');
    await writeFile(
      recipe,
      JSON.stringify({
        schemaVersion: 'rsi.recipe/v1',
        watchdog: false,
        policyExecution: { trust: 'strategy' },
        id: 'parameter-evolution',
        description: 'Tune the batch size.',
        application: {
          plugin: 'evolution.application',
          config: {
            baseline: { directory: './baseline' },
            target: {
              schema: {
                schemaVersion: 'rsi.target/v1',
                id: 'parameters',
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
        policy: {
          id: 'policy.parameter-agent',
          config: {
            maxTrials: 4,
            candidatesPerRound: 1,
          },
        },
        ...(customized
          ? { memory: { configFile: './scene/memory.yaml' } }
          : {}),
        reflection: { configFile: './scene/reflection.yaml' },
        bindings: {
          agent: { plugin: 'evolution.agent' },
          ...(customized
            ? { proposer: { config: { prompt: './propose.md' } } }
            : {}),
          evaluator: { plugin: 'evolution.evaluator' },
          selector: { config: { metric: 'score' } },
        },
      }),
    );
    const result = await runtime.manager.run(recipe, { id: 'evolution' });
    assert.equal(adjusted, skew);
    assert.equal(result.status, 'succeeded');
    const output = object(result.output);
    assert.equal(output.stopReason, 'max-proposal-rounds');
    assert.equal(Array.isArray(output.trials) && output.trials.length, 3);
    assert.equal(Object.hasOwn(output, 'memoryRef'), false);
    assert.notEqual(output.candidateRef, output.baselineCandidateRef);
    const reports = await runtime.manager.facts.list('evolution-runs');
    assert.deepEqual(
      events,
      customized
        ? [
            'evaluate:1',
            'propose',
            'memory',
            'reflection',
            'propose',
            'evaluate:2',
            'memory',
            'reflection',
            'propose',
            'evaluate:3',
            'memory',
            'reflection',
            'propose',
            'evaluate:4',
            'memory',
            'reflection',
          ]
        : [
            'evaluate:1',
            'propose',
            'reflection',
            'propose',
            'evaluate:2',
            'reflection',
            'propose',
            'evaluate:3',
            'reflection',
            'propose',
            'evaluate:4',
            'reflection',
            'memory',
          ],
      JSON.stringify(
        reports.map((item) => [item.kind, item.status, item.reason]),
      ),
    );
    assert.equal(
      await readFile(join(root, 'propose.md'), 'utf8'),
      'Research supported configuration changes.',
    );
    const calls = await runtime.manager.facts.list('calls');
    const proposerCalls = calls.filter((call) => call.bindingId === 'proposer');
    assert.equal(proposerCalls.length, 4);
    const initial = proposerCalls.find(
      (call) => object(call.output).status === 'no-change',
    );
    assert.ok(initial);
    const subsequent = proposerCalls.filter((call) => call !== initial);
    assert.notEqual(
      initial.policyRevisionRef,
      subsequent[0]!.policyRevisionRef,
    );
    assert.equal(
      subsequent[0]!.policyRevisionRef,
      subsequent[1]!.policyRevisionRef,
    );
    const runs = (await runtime.manager.facts.list('evolution-runs')).filter(
      (run) => run.kind === 'memory',
    );
    if (customized) {
      assert.ok(runs.some((run) => run.status === 'rejected'));
      assert.ok(runs.some((run) => run.status === 'no-change'));
    } else assert.equal(runs.length, 1);
    assert.ok(runs.some((run) => run.status === 'updated'));
    assert.equal(new Set(proposerCalls.map((c) => c.sessionId)).size, 4);
    const submitted = (
      await runtime.manager.facts.list('evolution-runs')
    ).filter((r) => r.kind === 'reflection' && r.status === 'submitted');
    assert.equal(submitted.length, 1);
    assert.equal(
      calls.filter(
        (call) =>
          call.contractId === 'contract.agent' &&
          call.metadata &&
          object(call.metadata).memory &&
          Array.isArray(object(call.metadata).memoryQueries) &&
          JSON.stringify(object(call.metadata).memoryQueries).includes(
            'session_query',
          ) &&
          calls.some(
            (parent) =>
              parent.callId === call.parentCallId &&
              parent.bindingId === 'proposer',
          ),
      ).length,
      3,
    );
    const resumed = await runtime.manager.run(recipe, {
      id: 'evolution',
      resume: true,
    });
    assert.deepEqual(resumed.output, result.output);
    assert.equal(
      (await runtime.manager.facts.list('calls')).length,
      calls.length,
    );
  });
}
