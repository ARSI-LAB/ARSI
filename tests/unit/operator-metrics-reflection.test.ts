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
import { glob, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { parseDocument } from 'yaml';
import {
  agentContract,
  type AgentInput,
  type AgentOutput,
  type JsonObject,
  type OperationDefinition,
} from '../../src/contracts/index.js';
import { object, string } from '../../src/shared/json.js';
import { loadOperatorRuntime } from '../fixtures/operator-proposer/runtime.js';
import {
  operatorFixtureSource,
  prepareOperatorProposerFixture,
} from '../fixtures/operator-proposer/setup.js';
import { useOperatorSdkTestEnvironment } from '../fixtures/operator-sdk/environment.js';
import { prepareFixtureProfiler } from '../fixtures/operator-sdk/setup.js';

const { createRuntime } = await loadOperatorRuntime();
useOperatorSdkTestEnvironment();

test('metrics proposals use Strategy revisions after each measured Session', async (t) => {
  const fixture = await prepareOperatorProposerFixture();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  const runtime = await createRuntime({ rootDirectory: fixture.root });
  t.after(() => runtime.dispose());
  const order: (string | JsonObject)[] = [];
  const advice = [
    'Try the second measured transformation.',
    'Stop searching after reviewing both transformations.',
  ];
  const agent: OperationDefinition<AgentInput, AgentOutput, JsonObject> = {
    id: 'agent.operator-round-review',
    contract: agentContract,
    configSchema: { type: 'object' },
    create: async () => ({
      async execute(request, context) {
        const input = object(
          JSON.parse(
            await readFile(join(request.cwd, 'context/input.json'), 'utf8'),
          ),
        );
        if (input.evidenceIndex) {
          const constraints = object(input.editConstraints);
          const session = Number(constraints.completedSessions);
          if (session === 1 || session > 3)
            return { text: 'Keep the Strategy unchanged' };
          const calls = join(request.cwd, 'context/evolution/calls');
          const summaries: { round: number; candidateMs: number }[] = [];
          for (const path of (await readdir(calls)).filter((p) =>
            p.endsWith('-summary.json'),
          )) {
            const summary = object(
              JSON.parse(await readFile(join(calls, path), 'utf8')),
            );
            const result = object(object(summary.experience).result);
            assert.ok(typeof summary.round === 'number');
            assert.ok(typeof result.candidateMs === 'number');
            summaries.push({
              round: summary.round,
              candidateMs: result.candidateMs,
            });
          }
          summaries.sort((a, b) => a.round - b.round);
          order.push({ review: summaries });
          assert.ok(
            summaries.length,
            'Reflection ran before the first metrics result',
          );
          const strategy = join(
            request.cwd,
            'candidate',
            dirname(string(constraints.entry)),
          );
          await writeFile(
            join(strategy, 'prompts-triton/diagnose-metrics.md'),
            advice[summaries.length - 1]!,
          );
          const parameters = join(strategy, 'config.json');
          const values = object(JSON.parse(await readFile(parameters, 'utf8')));
          const config = object(
            object(object(values.bindings).proposer).config,
          );
          config.historyWindow = summaries.length - 1;
          object(config.embedding).similarityThreshold = 0.8;
          await writeFile(parameters, JSON.stringify(values));
          for (const name of ['checkStrategy', 'submitStrategy']) {
            const result = object(await context.callAgentTool(name, {}));
            assert.equal(result.ok, true, JSON.stringify(result));
          }
          return {
            text: 'Adjusted diagnosis guidance and the number of recent rounds.',
          };
        }
        if (input.stage === 'diagnose') {
          order.push('static');
          await context.callAgentTool('submit_diagnosis', { issues: [] });
        } else if (input.stage === 'diagnose-metrics') {
          const prompt = await readFile(join(request.cwd, 'AGENTS.md'), 'utf8');
          const revision =
            advice.findIndex((text) => prompt.startsWith(text)) + 1;
          assert.ok(Array.isArray(input.history));
          order.push({
            proposalRevision: revision,
            history: input.history.map((s) => object(s).round!),
          });
          if (revision === 2)
            await context.callAgentTool('submit_diagnosis', {
              status: 'no-new-hypothesis',
              reason: advice[1]!,
            });
          else
            await context.callAgentTool('submit_diagnosis', {
              status: 'hypothesis',
              category: 'vector',
              summary: revision ? advice[0]! : 'Try the initial vector change.',
              reasoning:
                'The measured vector time supports a bounded experiment.',
              rootCause: 'Repeated vector operations.',
              recommendedFix: 'Compute the expression once.',
              evidence: [object(input.evidenceGuide).example],
            });
        } else if (input.stage === 'generate') {
          const diagnosis = object(object(input.analysis).diagnosis);
          const latency = diagnosis.summary === advice[0] ? 8 : 9;
          await writeFile(
            join(request.cwd, 'candidate', string(input.sourcePath)),
            operatorFixtureSource('fixture:latency=' + latency),
          );
          return { text: 'Applied the diagnosed vector change.' };
        } else {
          assert.equal(input.stage, 'summarize');
          return { text: 'Reviewed this round’s measured result.' };
        }
        return { text: 'Diagnosis submitted.' };
      },
      async dispose() {},
    }),
  };
  runtime.registry.registerOperation(agent);
  const recipe = parseDocument(await readFile(fixture.recipePath, 'utf8'));
  recipe.set('policyExecution', { trust: 'strategy' });
  recipe.set('reflection', { configFile: './reflection.yaml' });
  await writeFile(
    join(fixture.root, 'example', 'reflection.yaml'),
    JSON.stringify({
      trigger: { on: 'session-completed', every: 1 },
      evidence: { window: 'cumulative' },
    }),
  );
  recipe.set('policy', {
    id: 'policy.operator-search',
    config: {
      goal: 'Reduce measured latency',
      caseIds: ['fixed'],
      metricsEnabled: true,
      maxRounds: 5,
    },
  });
  recipe.setIn(['bindings', 'agent'], { plugin: agent.id, config: {} });
  recipe.setIn(['bindings', 'proposer'], {
    config: {
      task: { directory: './task' },
      embedding: {
        python: fixture.embeddingPython,
        modelDirectory: fixture.modelDirectory,
        identityFile: fixture.identityFile,
        resourcesDirectory: fixture.resourcesDirectory,
        retrievalScript: fixture.retrievalScript,
      },
    },
  });
  recipe.setIn(
    [
      'bindings',
      'evaluator',
      'config',
      'benchmark',
      'config',
      'profiling',
      'msprofBin',
    ],
    await prepareFixtureProfiler(fixture.root),
  );
  recipe.setIn(['budget', 'operations'], 256);
  recipe.setIn(['budget', 'evaluationRuns'], 14);
  await writeFile(fixture.recipePath, recipe.toString());
  const run = await runtime.manager.run(fixture.recipePath, {
    id: 'metrics-round-reflection',
  });
  assert.equal(run.status, 'succeeded', JSON.stringify(run));
  const reviews = (await runtime.manager.facts.list('evolution-runs')).filter(
    (r) => r.kind === 'reflection',
  );
  assert.equal(
    reviews.filter((r) => r.status === 'submitted').length,
    2,
    JSON.stringify(reviews.map((r) => [r.status, r.reason])),
  );
  assert.deepEqual(order, [
    'static',
    { proposalRevision: 0, history: [] },
    { review: [{ round: 1, candidateMs: 9 }] },
    { proposalRevision: 1, history: [] },
    {
      review: [
        { round: 1, candidateMs: 9 },
        { round: 2, candidateMs: 8 },
      ],
    },
    { proposalRevision: 2, history: [2] },
  ]);
  const experiment = join(fixture.root, '.rsi/experiments', string(run.id));
  const thresholds: number[] = [];
  for await (const path of glob('**/retrieval/request.json', {
    cwd: experiment,
  })) {
    const request = object(
      JSON.parse(await readFile(join(experiment, path), 'utf8')),
    );
    assert.equal(request.mode, 'metrics');
    assert.ok(typeof request.similarityThreshold === 'number');
    thresholds.push(request.similarityThreshold);
  }
  assert.deepEqual(
    thresholds.sort((a, b) => a - b),
    [0.6, 0.8],
  );
  const output = object(run.output);
  assert.equal(output.stopReason, 'no-new-hypothesis');
  assert.ok(Array.isArray(output.metricsRounds));
  assert.deepEqual(
    output.metricsRounds.map((value) => object(value).outcome),
    ['adopted', 'adopted', 'no-change'],
  );
});
