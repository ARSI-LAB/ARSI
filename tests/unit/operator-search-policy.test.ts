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

import { useOperatorSdkTestEnvironment } from '../fixtures/operator-sdk/environment.js';
import { prepareFixtureProfiler } from '../fixtures/operator-sdk/setup.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { type TestContext } from 'node:test';
import { parse, stringify } from 'yaml';
import {
  agentContract,
  type AgentInput,
  type AgentOutput,
  type JsonObject,
  type OperationDefinition,
  type RuntimeContext,
} from '../../src/contracts/index.js';
import { operatorbenchDefinition } from '../../src/plugins/evaluator-operatorbench/index.js';
import { Recipe } from '../../src/runtime/loaders/recipe.js';
import { readWatchdog } from '../../src/runtime/watchdog/records.js';
import { object, string } from '../../src/shared/json.js';
import {
  prepareOperatorProposerFixture,
  operatorFixtureSource,
} from '../fixtures/operator-proposer/setup.js';
import { loadOperatorRuntime } from '../fixtures/operator-proposer/runtime.js';

const { createRuntime } = await loadOperatorRuntime();
useOperatorSdkTestEnvironment();

async function setup(
  t: TestContext,
  options: {
    markers?: string[];
    format?: 'ascendc' | 'triton-ascend';
    noIssues?: boolean;
    maxAttempts?: number;
    repairLimit?: number;
    budget?: JsonObject;
    failSummary?: boolean;
    summarize?: (context: RuntimeContext) => Promise<AgentOutput>;
    diagnose?: (context: RuntimeContext) => Promise<AgentOutput>;
    diagnoseMetrics?: (
      context: RuntimeContext,
      input: JsonObject,
    ) => Promise<AgentOutput>;
  } = {},
) {
  const fixture = await prepareOperatorProposerFixture();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  const recipe = object(parse(await readFile(fixture.recipePath, 'utf8')));
  recipe.policy = {
    id: 'policy.operator-search',
    config: {
      goal: 'Test-only functional search',
      caseIds: ['fixed'],
      maxAttempts: options.maxAttempts ?? 3,
      repairLimit: options.repairLimit ?? 3,
      ...(options.diagnoseMetrics
        ? { metricsEnabled: true, maxRounds: 2 }
        : {}),
    },
  };
  if (options.format)
    object(object(recipe.application).config).format = options.format;
  const bindings = object(recipe.bindings);
  bindings.agent = { plugin: 'agent.operator-policy-fixture', config: {} };
  bindings.proposer = {
    plugin: 'proposer.operator',
    config: {
      agentRef: 'agent',
      task: { directory: join(fixture.root, 'example/task') },
      embedding: {
        python: fixture.embeddingPython,
        modelDirectory: fixture.modelDirectory,
        identityFile: fixture.identityFile,
        resourcesDirectory: fixture.resourcesDirectory,
        retrievalScript: fixture.retrievalScript,
      },
    },
  };
  recipe.budget = {
    evaluationRuns: 14,
    elapsedWallMs: 2400000,
    cleanupReserveMs: 60000,
    ...options.budget,
  };
  if (options.diagnoseMetrics) {
    const benchmark = object(
      object(object(bindings.evaluator).config).benchmark,
    );
    object(benchmark.config).profiling = {
      enabled: false,
      cacheEnabled: false,
      msprofBin: await prepareFixtureProfiler(fixture.root),
      maxAttempts: 1,
      attemptTimeoutSeconds: 10,
    };
  }
  await writeFile(fixture.recipePath, stringify(recipe));
  const runtime = await createRuntime({ rootDirectory: fixture.root });
  t.after(() => runtime.dispose());
  const requests: {
    input: JsonObject;
    source: string;
    instructions: string;
    caseMetrics?: unknown;
  }[] = [];
  let generated = 0;
  const agent: OperationDefinition<AgentInput, AgentOutput, JsonObject> = {
    id: 'agent.operator-policy-fixture',
    contract: agentContract,
    configSchema: { type: 'object' },
    async create() {
      return {
        async execute(request, context): Promise<AgentOutput> {
          const input = object(
            JSON.parse(
              await readFile(join(request.cwd, 'context/input.json'), 'utf8'),
            ),
          );
          const metricsPath = join(
            request.cwd,
            'context/task/case-metrics.json',
          );
          requests.push({
            ...(await readFile(metricsPath, 'utf8').then(
              (text) => ({ caseMetrics: JSON.parse(text) }),
              (error) => {
                if (error.code === 'ENOENT') return {};
                throw error;
              },
            )),
            input,
            instructions: await readFile(
              join(request.cwd, 'AGENTS.md'),
              'utf8',
            ),
            source: await readFile(
              join(request.cwd, 'context/sources', string(input.sourcePath)),
              'utf8',
            ),
          });
          const stage = input.stage;
          if (stage === 'diagnose-metrics' && options.diagnoseMetrics)
            return options.diagnoseMetrics(context, input);
          if (stage === 'diagnose') {
            if (options.diagnose) return options.diagnose(context);
            await context.callAgentTool('submit_diagnosis', {
              issues: options.noIssues
                ? []
                : [
                    {
                      issue_type: 'loop_invariant_hoisting',
                      issue_summary: 'Invariant expression inside loop',
                      problematic_code: ['        y = x + 1'],
                      evidence: ['x does not change in the visible loop'],
                    },
                  ],
            });
            return { text: 'Source diagnosis complete.' };
          }
          if (stage === 'diagnose-metrics') {
            await context.callAgentTool('submit_diagnosis', {
              status: 'hypothesis',
              category: 'vector',
              summary: 'Check the profiled vector operation',
              reasoning: 'The measured counter supports a bounded experiment',
              rootCause: 'The input expression repeats vector work',
              recommendedFix: 'Compute the repeated expression once',
              evidence: [object(object(input.evidenceGuide).example)],
            });
            return { text: 'Measured diagnosis complete.' };
          }
          if (stage === 'summarize') {
            if (options.failSummary) throw new Error('Fixture summary failure');
            if (options.summarize) return options.summarize(context);
            for (const [category, text] of [
              ['lesson', 'Measured fixture feedback'],
              ['avoid', 'Repeat failed changes'],
              ['try', 'Use another source-backed hypothesis'],
            ] as const) {
              await context.callAgentTool('register_insight', {
                category,
                text,
                basis: 'hypothesis',
              });
            }
            return { text: 'Measured facts guide the next attempt' };
          }
          const marker = options.markers?.[generated++];
          assert.deepEqual(request.capture, ['candidate']);
          assert.equal(request.tools, undefined);
          if (marker)
            await writeFile(
              join(request.cwd, 'candidate', string(input.sourcePath)),
              operatorFixtureSource(marker),
            );
          return { text: 'Fixture source change' };
        },
        async dispose() {},
      };
    },
  };
  runtime.registry.registerOperation(agent);
  return { ...fixture, ...runtime, requests };
}

test('operator search shares its benchmark task and limits opt-in Reflection to two tunable fields', async (t) => {
  const f = await setup(t);
  const declaration = object(parse(await readFile(f.recipePath, 'utf8')));
  delete declaration.memory;
  delete declaration.reflection;
  assert.equal(
    (
      await Recipe.fromJSON(declaration, f.registry, {
        sourcePath: f.recipePath,
      })
    ).reflection,
    undefined,
  );
  declaration.reflection = true;
  const recipe = await Recipe.fromJSON(declaration, f.registry, {
    sourcePath: f.recipePath,
  });
  assert.equal(recipe.memory?.trigger.on, 'policy-completed');
  assert.equal(recipe.memory?.evidenceView, 'training');
  assert.equal(recipe.reflection?.evidenceView, 'training');
  assert.equal(recipe.memory?.config.agentRef, 'agent');
  assert.equal(recipe.reflection?.config.agentRef, 'agent');
  assert.equal(recipe.reflection?.trigger.on, 'after-step');
  assert.equal(recipe.reflection?.evidenceWindow, 'cumulative');
  assert.deepEqual(recipe.reflection?.targets, {
    proposer: {
      resources: [],
      parameters: {
        '/historyWindow': { minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
        '/embedding/similarityThreshold': { minimum: 0, maximum: 1 },
      },
    },
  });
  assert.equal(
    object(recipe.bindings.evaluator!.config.task).directory,
    object(recipe.bindings.proposer!.config.task).directory,
  );
  object(declaration.budget).evaluationRuns = 0;
  await writeFile(f.recipePath, stringify(declaration));
  await assert.rejects(
    f.manager.run(f.recipePath, { id: 'default-evolution' }),
    /Budget exceeded: evaluationRuns/,
  );
  const experiment = await f.manager.get('default-evolution');
  assert.ok(object(experiment.application).initialCandidateRef);
  assert.equal(object(experiment.evolution).memoryLibrary, 'default');
  assert.deepEqual(await f.manager.facts.list('memory-revisions'), []);
});
test('operator search inherits policy prompt paths while resolving recipe overrides from the recipe', async (t) => {
  const f = await setup(t);
  const recipe = await Recipe.load(f.recipePath, f.registry);
  assert.equal(
    recipe.bindings.proposer!.config.promptsDirectory,
    fileURLToPath(
      new URL(
        '../../src/policies/operator-search/prompts-triton',
        import.meta.url,
      ),
    ),
  );
  assert.equal(
    recipe.bindings.summarizer!.config.promptFile,
    fileURLToPath(
      new URL(
        '../../src/policies/operator-search/prompts-triton/summarize.md',
        import.meta.url,
      ),
    ),
  );
  assert.equal(
    object(recipe.bindings.proposer!.config.task).directory,
    join(f.root, 'example/task'),
  );
  const overridden = object(parse(await readFile(f.recipePath, 'utf8')));
  object(object(object(overridden.bindings).proposer).config).promptsDirectory =
    './custom-prompts';
  await writeFile(f.recipePath, stringify(overridden));
  const custom = await Recipe.load(f.recipePath, f.registry);
  assert.equal(
    custom.bindings.proposer!.config.promptsDirectory,
    join(f.root, 'example/custom-prompts'),
  );
});

for (const [format, directory, generationGuidance] of [
  ['triton-ascend', 'prompts-triton', 'GM round-trip consumer tracking'],
  ['ascendc', 'prompts-ascendc', 'AscendC programming constraints'],
] as const) {
  test(`${format} search locks and delivers the ngo-agent stage prompts`, async (t) => {
    const f = await setup(t, {
      markers: ['fixture:incorrect', 'fixture:latency=8'],
    });
    const declaration = object(parse(await readFile(f.recipePath, 'utf8')));
    object(object(declaration.application).config).format = format;
    Object.assign(object(object(declaration.policy).config), {
      metricsEnabled: true,
      maxRounds: 1,
    });
    const evaluator = object(
      object(object(declaration.bindings).evaluator).config,
    );
    object(object(evaluator.benchmark).config).profiling = {
      enabled: false,
      cacheEnabled: false,
      collection: 'Default',
      warmup: 25,
      maxAttempts: 1,
      attemptTimeoutSeconds: 10,
      msprofBin: await prepareFixtureProfiler(f.root),
    };
    await writeFile(f.recipePath, stringify(declaration));
    const recipe = await Recipe.load(f.recipePath, f.registry);
    const prompts = fileURLToPath(
      new URL(
        '../../src/policies/operator-search/' + directory,
        import.meta.url,
      ),
    );
    assert.equal(recipe.bindings.proposer!.config.promptsDirectory, prompts);
    assert.equal(
      recipe.bindings.summarizer!.config.promptFile,
      join(prompts, 'summarize.md'),
    );
    const experiment = await f.manager.run(f.recipePath, {
      id: format + '-prompts',
    });
    assert.equal(experiment.status, 'succeeded');
    for (const measurement of await f.manager.facts.list('measurements')) {
      const conditions = await f.manager
        .artifactsFor(string(experiment.id))
        .readJson(string(object(measurement.conditions).artifactRef));
      assert.equal(object(object(conditions).evaluation).format, format);
    }
    const definition = await f.manager.facts.read(
      'definitions',
      string(experiment.id),
    );
    const locked = object(object(definition.recipe).bindings);
    const lockedPrompts = string(
      object(object(locked.proposer).config).promptsDirectory,
    );
    const lockedSummary = string(
      object(object(locked.summarizer).config).promptFile,
    );
    assert.notEqual(lockedPrompts, prompts);
    assert.notEqual(lockedSummary, join(prompts, 'summarize.md'));
    for (const stage of [
      'diagnose',
      'generate',
      'repair',
      'diagnose-metrics',
      'generate-metrics',
      'summarize',
    ]) {
      const selected = await readFile(join(prompts, stage + '.md'), 'utf8');
      assert.match(selected, /ngo-agent/);
      if (stage === 'generate')
        assert.ok(selected.includes(generationGuidance));
      if (stage === 'diagnose-metrics')
        assert.match(selected, /no-new-hypothesis/);
      if (stage === 'summarize') assert.match(selected, /agent-report/);
      assert.equal(
        await readFile(
          stage === 'summarize'
            ? lockedSummary
            : join(lockedPrompts, stage + '.md'),
          'utf8',
        ),
        selected,
      );
    }
    const delivered = f.requests.map(({ input, instructions }) => ({
      stage:
        input.stage === 'generate' && input.phase === 'metrics'
          ? 'generate-metrics'
          : string(input.stage),
      instructions,
    }));
    assert.deepEqual(
      delivered.map(({ stage }) => stage),
      [
        'diagnose',
        'generate',
        'repair',
        'summarize',
        'diagnose-metrics',
        'generate-metrics',
        'summarize',
      ],
    );
    for (const { stage, instructions } of delivered) {
      const selected = await readFile(join(prompts, stage + '.md'), 'utf8');
      assert.ok(instructions.startsWith(selected.trimEnd()));
      if (format === 'triton-ascend' && stage === 'generate') {
        assert.match(instructions, /core_partition[\s\S]*launch grid/);
        assert.match(
          instructions,
          /every supported input and launch configuration/,
        );
        assert.doesNotMatch(
          instructions,
          /Only modify the .@triton\.jit. kernel function body/,
        );
      }
      if (format === 'triton-ascend' && stage === 'generate-metrics') {
        assert.match(instructions, /verified incumbent/);
        assert.doesNotMatch(instructions, /fix the stated failure first/i);
      }
    }
    const bindings = object(declaration.bindings);
    object(object(bindings.proposer).config).promptsDirectory = './own-prompts';
    bindings.summarizer = { config: { promptFile: './own-summary.md' } };
    const custom = await Recipe.fromJSON(declaration, f.registry, {
      sourcePath: f.recipePath,
    });
    assert.equal(
      custom.bindings.proposer!.config.promptsDirectory,
      join(f.root, 'example/own-prompts'),
    );
    assert.equal(
      custom.bindings.summarizer!.config.promptFile,
      join(f.root, 'example/own-summary.md'),
    );
  });
}

test('static SDK search summarizes a failed repair chain and delivers it to a fresh entry attempt before adopting and retesting', async (t) => {
  const f = await setup(t, {
    markers: [
      'fixture:incorrect',
      'fixture:latency=12',
      'fixture:incorrect # second attempt',
      'fixture:latency=8',
    ],
  });
  const experiment = await f.manager.run(f.recipePath, { id: 'static-search' });
  assert.equal(experiment.status, 'succeeded');
  const output = object(experiment.output);
  const attempts = (output.attempts as JsonObject[]).map((value) =>
    object(value),
  );
  assert.deepEqual(
    attempts.map((a) => [a.outcome, a.repairCount, a.accepted]),
    [
      ['verified-no-gain', 1, false],
      ['adopted', 1, true],
    ],
  );
  assert.equal(output.stopReason, 'accepted');
  assert.equal(output.finalValidity, 'valid');
  assert.equal(output.finalTimingStable, false);
  assert.equal(output.historyRef, attempts[1]!.historyRef);
  assert.deepEqual(
    f.requests.map((r) => object(r.input).stage),
    [
      'diagnose',
      'generate',
      'repair',
      'summarize',
      'generate',
      'repair',
      'summarize',
    ],
  );
  assert.equal(
    f.requests[2]!.source,
    operatorFixtureSource('fixture:incorrect'),
  );
  assert.equal(f.requests[4]!.source, f.entrySource);
  assert.match(
    JSON.stringify(object(f.requests[4]!.input).history),
    /candidateMs.*12/,
  );
  assert.match(
    JSON.stringify(object(f.requests[4]!.input).history),
    /Measured fixture feedback/,
  );
  const best = await f.manager.facts.read(
    'candidates',
    string(output.bestCandidateRef),
  );
  const winningParent = await f.manager.facts.read(
    'candidates',
    string(best.parentRef),
  );
  assert.equal(
    winningParent.parentRef,
    object(experiment.application).initialCandidateRef,
  );
  assert.equal(object(experiment.usage).evaluationRuns, 7);
  const calls = await f.manager.facts.list('calls');
  const resumed = await f.manager.run(f.recipePath, {
    id: 'static-search',
    resume: true,
  });
  assert.deepEqual(resumed.usage, experiment.usage);
  assert.deepEqual(await f.manager.facts.list('calls'), calls);
  assert.ok(
    (await f.manager.facts.list('instances')).every(
      (i) => i.status === 'released',
    ),
  );
});

test('empty diagnosis performs only baseline and final SDK measurements without a fabricated summary', async (t) => {
  const f = await setup(t, { noIssues: true });
  const result = await f.manager.run(f.recipePath, { id: 'no-issues' });
  const output = object(result.output);
  assert.equal(output.stopReason, 'no-static-issues');
  assert.deepEqual(output.attempts, []);
  assert.equal(output.historyRef, null);
  assert.equal(object(result.usage).evaluationRuns, 3);
  assert.equal(f.requests.length, 1);
});

test('three unchanged attempts each receive a real summary while SDK only evaluates baseline and final', async (t) => {
  const f = await setup(t);
  const result = await f.manager.run(f.recipePath, { id: 'unchanged' });
  const output = object(result.output);
  assert.equal(output.stopReason, 'max-attempts');
  assert.deepEqual(
    (output.attempts as JsonObject[]).map((a) => a.outcome),
    ['no-change', 'no-change', 'no-change'],
  );
  assert.equal(object(result.usage).evaluationRuns, 3);
  assert.equal(f.requests.length, 7);
});

test('repeated insight registrations are acknowledged and recorded once across a summary supplement', async (t) => {
  const lesson = {
    category: 'lesson',
    text: 'Compare the evaluated source first.',
    basis: 'hypothesis',
  };
  const otherBasis = { ...lesson, basis: 'agent-report' };
  const otherCategory = { ...lesson, category: 'try' };
  const otherText = { ...lesson, text: 'Compare the kernel inputs.' };
  let rounds = 0;
  const f = await setup(t, {
    maxAttempts: 1,
    async summarize(context) {
      const register = (insight: JsonObject) =>
        context.callAgentTool('register_insight', insight);
      if (++rounds === 1) {
        await assert.rejects(register({ ...lesson, text: '  ' }));
        assert.deepEqual(
          await Promise.all([register(lesson), register(lesson)]),
          [{ accepted: true }, { accepted: true }],
        );
        return { text: '' };
      }
      for (const insight of [lesson, otherBasis, otherCategory, otherText])
        assert.deepEqual(await register(insight), { accepted: true });
      return { text: 'The attempt kept the original candidate.' };
    },
  });
  const experiment = await f.manager.run(f.recipePath, {
    id: 'unique-insights',
  });
  assert.equal(experiment.status, 'succeeded');
  assert.equal(rounds, 2);
  const history = object(
    await f.manager
      .artifactsFor('unique-insights')
      .readJson(string(object(experiment.output).historyRef)),
  );
  assert.ok(Array.isArray(history.summaryRefs));
  const summary = object(
    await f.manager
      .artifactsFor('unique-insights')
      .readJson(string(history.summaryRefs[0])),
  );
  assert.deepEqual(summary.lessons, [
    { text: lesson.text, basis: lesson.basis },
    { text: otherBasis.text, basis: otherBasis.basis },
    { text: otherText.text, basis: otherText.basis },
  ]);
  assert.deepEqual(summary.tryPatterns, [
    { text: otherCategory.text, basis: otherCategory.basis },
  ]);
  const calls = await f.manager.facts.list('calls');
  const summaryCall = calls.find((call) => call.bindingId === 'summarizer');
  assert.ok(summaryCall);
  const summaryAgent = calls.find(
    (call) =>
      call.bindingId === 'agent' && call.parentCallId === summaryCall.callId,
  );
  assert.ok(summaryAgent);
  assert.deepEqual(
    object(summaryAgent.output).toolCalls,
    [lesson, otherBasis, otherCategory, otherText].map((input) => ({
      name: 'register_insight',
      input,
    })),
  );
});

test('three attempts with three repairs stay within fifteen SDK runs and restart from entry source', async (t) => {
  const f = await setup(t, {
    markers: Array.from(
      { length: 12 },
      (_, i) => `fixture:incorrect # variant-${i}`,
    ),
    budget: { evaluationRuns: 15 },
  });
  const result = await f.manager.run(f.recipePath, { id: 'repair-ceiling' });
  const output = object(result.output);
  assert.deepEqual(
    (output.attempts as JsonObject[]).map((a) => [a.outcome, a.repairCount]),
    Array.from({ length: 3 }, () => ['verification-failed', 3]),
  );
  assert.equal(object(result.usage).evaluationRuns, 15);
  assert.equal(f.requests.length, 16);
  const fresh = f.requests.filter((r) => object(r.input).stage === 'generate');
  assert.equal(fresh.length, 3);
  assert.ok(fresh.every((r) => r.source === f.entrySource));
  assert.equal(
    output.bestCandidateRef,
    object(result.application).initialCandidateRef,
  );
});

test('configured static attempts and repairs exceed former ceilings and resume recorded histories', async (t) => {
  const f = await setup(t, {
    maxAttempts: 4,
    repairLimit: 4,
    markers: Array.from(
      { length: 20 },
      (_, i) => `fixture:incorrect # extended-${i}`,
    ),
    budget: { evaluationRuns: 23 },
  });
  const result = await f.manager.run(f.recipePath, { id: 'extended-static' });
  const output = object(result.output);
  const attempts = output.attempts as JsonObject[];
  assert.equal(output.stopReason, 'max-attempts');
  assert.equal(attempts.length, 4);
  assert.ok(attempts.every((attempt) => attempt.repairCount === 4));
  assert.ok(
    attempts.every(
      (attempt) => (attempt.candidateRefs as string[]).length === 5,
    ),
  );
  assert.equal(object(result.usage).evaluationRuns, 23);
  const lastGeneration = f.requests
    .filter((request) => object(request.input).stage === 'generate')
    .at(-1)!;
  assert.equal(
    (object(lastGeneration.input).history as JsonObject[]).length,
    3,
  );
  const finalHistory = object(
    await f.manager
      .artifactsFor('extended-static')
      .readJson(string(output.historyRef)),
  );
  assert.equal((finalHistory.summaryRefs as string[]).length, 4);
  const calls = await f.manager.facts.list('calls');
  const resumed = await f.manager.run(f.recipePath, {
    id: 'extended-static',
    resume: true,
  });
  assert.deepEqual(resumed.output, result.output);
  assert.deepEqual(await f.manager.facts.list('calls'), calls);
});

test('summary failure prevents adoption and retry repeats the unfinished summary', async (t) => {
  const f = await setup(t, {
    markers: ['fixture:latency=8'],
    failSummary: true,
  });
  await assert.rejects(
    f.manager.run(f.recipePath, { id: 'failed-summary' }),
    /Fixture summary failure/,
  );
  const failed = await f.manager.get('failed-summary');
  assert.match(string(failed.error), /Fixture summary failure/);
  assert.equal(
    object(failed.partialOutput).bestCandidateRef,
    object(failed.application).initialCandidateRef,
  );
  assert.equal(object(failed.partialOutput).finalValidity, null);
  const before = {
    calls: await f.manager.facts.list('calls'),
    count: f.requests.length,
  };
  await assert.rejects(
    f.manager.run(f.recipePath, { id: 'failed-summary', resume: true }),
    /Fixture summary failure/,
  );
  assert.equal(f.requests.length, before.count + 1);
  for (const call of before.calls.filter((call) => call.status === 'succeeded'))
    assert.deepEqual(
      await f.manager.facts.read('calls', string(call.callId)),
      call,
    );
  assert.ok((await f.manager.facts.list('call-attempts')).length > 0);
});

for (const phase of ['static', 'metrics'] as const)
  test(`${phase} summary exhaustion leaves the incumbent and measured work intact`, async (t) => {
    const f = await setup(t, {
      markers: ['fixture:latency=8'],
      noIssues: phase === 'metrics',
      ...(phase === 'metrics'
        ? {
            async diagnoseMetrics(context, input) {
              await context.callAgentTool('submit_diagnosis', {
                status: 'hypothesis',
                category: 'vector',
                summary: 'Measured vector activity',
                reasoning: 'The profile identifies a vector metric',
                rootCause: 'A hypothesis about vector work',
                recommendedFix: 'Test vector work hoisting',
                evidence: [object(input.evidenceGuide).example],
              });
              return { text: '' };
            },
          }
        : {}),
      async summarize() {
        return { text: '  ' };
      },
    });
    await assert.rejects(
      f.manager.run(f.recipePath, { id: `missing-${phase}-summary` }),
      /Agent delivery incomplete.*Write the attempt summary/,
    );
    const record = await f.manager.get(`missing-${phase}-summary`);
    assert.equal(record.status, 'failed');
    const partial = object(record.partialOutput);
    assert.equal(
      partial.bestCandidateRef,
      object(record.application).initialCandidateRef,
    );
    assert.equal(partial.finalMeasurementRef, null);
    const calls = await f.manager.facts.list('calls');
    const generation = calls.find(
      (call) =>
        call.bindingId === 'proposer' &&
        object(call.output ?? {}).status === 'created',
    );
    assert.ok(generation);
    assert.ok(
      calls.some(
        (call) =>
          call.bindingId === 'evaluator' &&
          call.status === 'succeeded' &&
          object(call.input).action === 'evaluate' &&
          object(call.input).candidateRef ===
            object(generation.output).candidateRef,
      ),
    );
    assert.equal(
      f.requests.filter(({ input }) => input.stage === 'summarize').length,
      4,
    );
    const requestCount = f.requests.length;
    await assert.rejects(
      f.manager.run(f.recipePath, {
        id: `missing-${phase}-summary`,
        resume: true,
      }),
      /Agent delivery incomplete.*Write the attempt summary/,
    );
    assert.equal(f.requests.length, requestCount);
  });

test('initial static diagnosis exhaustion records one failed attempt and retains the baseline', async (t) => {
  const f = await setup(t, {
    async diagnose(context) {
      await assert.rejects(
        context.callAgentTool('submit_diagnosis', {
          issues: [
            {
              issue_type: 'loop_invariant_hoisting',
              issue_summary: 'A claimed invariant',
              problematic_code: ['not in the source'],
              evidence: ['The claim is unsupported'],
            },
          ],
        }),
        /does not occur/,
      );
      return { text: 'No valid diagnosis.' };
    },
  });
  const result = await f.manager.run(f.recipePath, {
    id: 'unavailable-diagnosis',
  });
  assert.equal(result.status, 'succeeded');
  const output = object(result.output);
  assert.equal(output.stopReason, 'diagnosis-unavailable');
  assert.equal(
    output.bestCandidateRef,
    object(result.application).initialCandidateRef,
  );
  assert.ok(Array.isArray(output.attempts));
  assert.deepEqual(
    output.attempts.map((attempt) => object(attempt).outcome),
    ['proposal-failed'],
  );
  assert.deepEqual(
    f.requests.map(({ input }) => input.stage),
    ['diagnose', 'diagnose', 'diagnose', 'diagnose', 'summarize'],
  );
});

test('a blank metric diagnosis reason is rejected and a supplement can supply one', async (t) => {
  let rounds = 0;
  const f = await setup(t, {
    noIssues: true,
    async diagnoseMetrics(context, input) {
      if (++rounds === 1) {
        await assert.rejects(
          context.callAgentTool('submit_diagnosis', {
            status: 'no-new-hypothesis',
            reason: '  ',
          }),
        );
        await assert.rejects(
          context.callAgentTool('submit_diagnosis', {
            status: 'hypothesis',
            category: 'vector',
            summary: 'Measured vector activity',
            reasoning: '  ',
            rootCause: 'Speculative vector overhead',
            recommendedFix: 'Hoist vector work',
            evidence: [object(input.evidenceGuide).example],
          }),
        );
        return { text: 'No valid diagnosis yet.' };
      }
      await context.callAgentTool('submit_diagnosis', {
        status: 'no-new-hypothesis',
        reason: 'The profile offers no supported transformation.',
      });
      return { text: '' };
    },
  });
  const result = await f.manager.run(f.recipePath, {
    id: 'nonblank-diagnosis',
  });
  assert.equal(result.status, 'succeeded');
  assert.equal(object(result.output).stopReason, 'no-new-hypothesis');
  assert.equal(rounds, 2);
});

for (const phase of ['static', 'metrics'] as const)
  test(`AscendC metrics use a rejected ${phase} candidate as read-only context`, async (t) => {
    const f = await setup(t, {
      markers: ['fixture:latency=15', 'fixture:latency=8'],
      maxAttempts: 1,
      noIssues: phase === 'metrics',
      format: 'ascendc',
      async diagnoseMetrics(context, input) {
        if (phase === 'static' && input.exploration === undefined) {
          await context.callAgentTool('submit_diagnosis', {
            status: 'no-new-hypothesis',
            reason: 'The subsequent profile offers no new transformation.',
          });
          return { text: '' };
        }
        await context.callAgentTool('submit_diagnosis', {
          status: 'hypothesis',
          category: 'vector',
          summary: 'Tune the structural experiment',
          reasoning:
            'Use the incumbent vector evidence and the slower alternative',
          rootCause: 'Speculative vector overhead',
          recommendedFix: 'Hoist vector work in the alternative layout',
          evidence: [object(object(input.evidenceGuide).example)],
        });
        return { text: '' };
      },
    });
    const result = await f.manager.run(f.recipePath, {
      id: phase + '-exploration',
    });
    assert.equal(result.status, 'succeeded');
    assert.equal(object(result.output).finalValidity, 'valid');
    const feedbackRound = phase === 'static' ? 0 : 1;
    const diagnosis = f.requests.filter(
      ({ input }) => input.stage === 'diagnose-metrics',
    )[feedbackRound];
    const generation = f.requests.filter(
      ({ input }) => input.stage === 'generate' && input.phase === 'metrics',
    )[feedbackRound];
    assert.match(diagnosis?.source ?? '', /fixture:latency=10/u);
    const evidence = object(diagnosis?.input.exploration);
    assert.equal(evidence.latencyMs, 15);
    assert.equal(object(evidence.profileFeedback).status, 'completed');
    assert.deepEqual(evidence.sourceFiles, [
      {
        path: 'input.py',
        content: operatorFixtureSource('fixture:latency=15'),
      },
    ]);
    assert.deepEqual(generation?.input.exploration, evidence);
    assert.match(generation?.source ?? '', /fixture:latency=10/u);
  });

test('independent timing instability retains the generated candidate and completed search; recovery adds no effects', async (t) => {
  const f = await setup(t, { markers: ['fixture:latency=8'] });
  const counter = join(f.root, 'worker-count');
  await writeFile(counter, '0');
  const worker = await readFile(f.worker, 'utf8');
  await writeFile(
    f.worker,
    worker.replace(
      'const latency = Number(',
      `const countPath = ${JSON.stringify(counter)};
const count = Number(await readFile(countPath, 'utf8'));
await writeFile(countPath, String(count + 1));
const latency = Number(`,
    ),
  );
  const experiment = await f.manager.run(f.recipePath, {
    id: 'unstable-final',
  });
  const output = object(experiment.output);
  assert.equal(experiment.status, 'succeeded');
  assert.equal(output.finalValidity, 'valid');
  assert.equal(output.finalTimingStable, false);
  assert.equal(output.stopReason, 'accepted');
  assert.equal(
    (await f.manager.facts.read('candidates', string(output.bestCandidateRef)))
      .parentRef,
    object(experiment.application).initialCandidateRef,
  );
  assert.equal(await readFile(counter, 'utf8'), '4');
  const callsBefore = await f.manager.facts.list('calls');
  await f.manager.run(f.recipePath, { id: 'unstable-final', resume: true });
  assert.deepEqual(await f.manager.facts.list('calls'), callsBefore);
  assert.equal(await readFile(counter, 'utf8'), '4');
});

test('SDK infrastructure failure stops static search without being treated as a repairable candidate', async (t) => {
  const f = await setup(t, { markers: ['fixture:infrastructure'] });
  await assert.rejects(
    f.manager.run(f.recipePath, { id: 'infrastructure-stop' }),
  );
  assert.deepEqual(
    f.requests.map((r) => object(r.input).stage),
    ['diagnose', 'generate'],
  );
});

test('Watchdog diagnoses a failed baseline full-call without repeating the replay on resume', async (t) => {
  const f = await setup(t, { format: 'ascendc' });
  // The Windows worker hook must be installed before loading the Agent fixture.
  const { mockAgentEnvironment } = await import(
    '../fixtures/agent-execution.js'
  );
  mockAgentEnvironment(t, { ARSI_CODEX_HOME: join(f.root, 'codex-home') });
  const recipe = object(parse(await readFile(f.recipePath, 'utf8')));
  delete recipe.watchdog;
  object(recipe.bindings).agent = {
    plugin: 'agent.codex',
    config: {
      executable: join(process.cwd(), 'tests/fixtures/watchdog/codex.cjs'),
    },
  };
  await writeFile(f.recipePath, JSON.stringify(recipe));
  await writeFile(
    join(f.root, 'example/baseline/input.py'),
    operatorFixtureSource('fixture:latency=10 fixture:full-incorrect'),
  );
  const id = 'baseline-replay-incorrect';
  for (const resume of [false, true]) {
    await assert.rejects(
      f.manager.run(f.recipePath, { id, resume }),
      /Watchdog blocked/,
    );
    const record = await f.manager.get(id);
    assert.equal(record.status, 'failed');
    assert.equal(record.partialOutput, undefined);
    assert.equal(record.output, undefined);
    assert.equal(object(record.usage).evaluationRuns, 2);
  }
  const incidents = await readWatchdog(f.manager.facts, id);
  assert.equal(incidents.length, 2);
  for (const incident of incidents) {
    assert.equal(incident.trigger, 'experiment-failed');
    assert.match(
      string(incident.detail),
      /baseline full-call replay failed precision/i,
    );
    assert.equal(incident.decision, 'blocked');
  }
  const calls = await f.manager.facts.list('calls');
  assert.ok(!calls.some((call) => call.bindingId === 'proposer'));
  const replays = calls.filter(
    (call) =>
      call.bindingId === 'evaluator' &&
      object(call.input).action === 'full-call',
  );
  assert.equal(replays.length, 1);
  const replay = object(replays[0]!.output);
  assert.equal(replay.precisionPassed, false);
  const measurement = await f.manager.facts.read(
    'measurements',
    string(replay.measurementRef),
  );
  assert.equal(
    object(object(measurement.metrics).fullCallMeanMs).status,
    'unavailable',
  );
});

test('Manager stops operator search at the shared evaluation budget and releases acquired instances', async (t) => {
  const f = await setup(t, {
    markers: ['fixture:latency=8'],
    budget: { evaluationRuns: 1 },
  });
  const id = 'evaluation-budget';
  await assert.rejects(
    f.manager.run(f.recipePath, { id }),
    /Budget exceeded: evaluationRuns/,
  );
  const experiment = await f.manager.get(id);
  assert.equal(experiment.status, 'failed');
  assert.equal(object(experiment.usage).evaluationRuns, 1);
  assert.equal(f.requests.length, 0);
  const instances = await f.manager.facts.list('instances');
  assert.ok(instances.length > 0);
  assert.ok(instances.every((instance) => instance.status === 'released'));

  const calls = await f.manager.facts.list('calls');
  const requests = f.requests.length;
  await assert.rejects(
    f.manager.run(f.recipePath, { id, resume: true }),
    /Budget exceeded: evaluationRuns/,
  );
  for (const call of calls.filter((call) => call.status === 'succeeded'))
    assert.deepEqual(
      await f.manager.facts.read('calls', string(call.callId)),
      call,
    );
  assert.equal(f.requests.length, requests);
  assert.ok((await f.manager.facts.list('call-attempts')).length > 0);
  const retried = await f.manager.get(id);
  assert.equal(retried.status, 'failed');
  assert.equal(object(retried.usage).evaluationRuns, 1);
  const previousIds = new Set(calls.map((call) => call.callId));
  const completed = (await f.manager.facts.list('calls')).filter(
    (call) => call.status === 'succeeded' && !previousIds.has(call.callId),
  );
  assert.equal(completed.length, 2);
  assert.ok(completed.every((call) => call.bindingId === '_application'));
  assert.deepEqual(completed.map((call) => call.path).sort(), [
    'acquire',
    'release',
  ]);
  assert.equal(
    object(completed[0]!.input).instanceId,
    object(completed[1]!.input).instanceId,
  );
  assert.ok(
    (await f.manager.facts.list('instances')).every(
      (instance) => instance.status === 'released',
    ),
  );
});

test('budget failure delivers a materializable incumbent before its final assessment', async (t) => {
  const f = await setup(t, {
    markers: ['fixture:latency=8'],
    budget: { evaluationRuns: 3 },
  });
  const id = 'before-final';
  await assert.rejects(f.manager.run(f.recipePath, { id }), /budget/i);
  const show = (...args: string[]) =>
    object(
      JSON.parse(
        execFileSync(
          process.execPath,
          [
            '--import',
            import.meta.resolve('tsx'),
            fileURLToPath(
              new URL('../../src/entries/cli/main.ts', import.meta.url),
            ),
            'show',
            id,
            ...args,
          ],
          {
            cwd: f.root,
            encoding: 'utf8',
            env: { ...process.env, HOME: f.root, USERPROFILE: f.root },
            timeout: 30000,
          },
        ),
      ),
    );
  const record = show();
  assert.equal(record.status, 'failed');
  assert.equal(record.budgetMetric, 'evaluationRuns');
  assert.equal(record.output, undefined);
  const partial = object(record.partialOutput);
  assert.equal(partial.finalMeasurementRef, null);
  assert.equal(partial.finalDecisionRef, null);
  assert.equal(partial.finalValidity, null);
  const candidate = await f.manager.facts.read(
    'candidates',
    string(partial.bestCandidateRef),
  );
  const measurement = await f.manager.facts.read(
    'measurements',
    string(partial.bestMeasurementRef),
  );
  assert.equal(
    partial.bestCandidateRef,
    object(record.application).initialCandidateRef,
  );
  assert.equal(candidate.parentRef, null);
  assert.equal(measurement.candidateRef, candidate.ref);
  assert.equal(
    object(object(measurement.metrics).fullCallMeanMs).status,
    'available',
  );
  const exported = join(f.root, 'export');
  await f.manager
    .artifactsFor(id)
    .materialize(string(candidate.artifactRef), exported);
  assert.equal(
    await readFile(join(exported, 'input.py'), 'utf8'),
    operatorFixtureSource('fixture:latency=10'),
  );

  // A killed worker leaves the running experiment fact and the committed journal.
  const running = { ...record, status: 'running' };
  for (const field of [
    'partialOutput',
    'stopReason',
    'budgetMetric',
    'error',
    'finishedAt',
  ])
    Reflect.deleteProperty(running, field);
  await f.manager.facts.write('experiments', id, running);
  assert.deepEqual(show('--checkpoint'), {
    ...running,
    partialOutput: partial,
  });
  assert.deepEqual(await f.manager.get(id), running);
});

for (const [marker, milliseconds, accepted] of [
  ['fixture:full-call=9', 9, true],
  ['fixture:full-call=15', 15, false],
  ['fixture:full-incorrect', null, false],
] as const) {
  test(`Ascend C delivery with ${marker} pairs its selected artifact with its own valid full-call measurement`, async (t) => {
    const f = await setup(t, {
      markers: [`fixture:latency=8 ${marker}`],
    });
    const recipe = object(parse(await readFile(f.recipePath, 'utf8')));
    object(object(recipe.application).config).format = 'ascendc';
    await writeFile(f.recipePath, stringify(recipe));
    const experiment = await f.manager.run(f.recipePath, {
      id: `full-call-${milliseconds}`,
    });
    assert.equal(experiment.status, 'succeeded');
    const output = object(experiment.output);
    assert.equal(
      output.finalValidity,
      milliseconds === null ? 'invalid' : 'valid',
    );
    assert.equal(typeof output.finalDecisionRef, 'string');
    const delivery = object(output.delivery);
    const initial = object(experiment.application).initialCandidateRef;
    assert.equal(delivery.accepted, accepted);
    assert.notEqual(delivery.rankedCandidateRef, initial);
    assert.equal(
      output.bestCandidateRef,
      accepted ? delivery.rankedCandidateRef : initial,
    );
    assert.equal(
      output.bestMeasurementRef,
      accepted
        ? delivery.candidateMeasurementRef
        : delivery.baselineMeasurementRef,
    );
    const candidate = await f.manager.facts.read(
      'candidates',
      string(output.bestCandidateRef),
    );
    const selected = await f.manager.facts.read(
      'measurements',
      string(output.bestMeasurementRef),
    );
    assert.equal(candidate.experimentId, experiment.id);
    assert.equal(selected.experimentId, experiment.id);
    assert.equal(selected.candidateRef, candidate.ref);
    const provenance = object(
      await f.manager
        .artifactsFor(string(experiment.id))
        .readJson(string(object(selected.provenance).artifactRef)),
    );
    assert.equal(provenance.artifactRef, candidate.artifactRef);
    assert.equal(selected.status, 'succeeded');
    assert.equal(
      object(object(object(selected.metrics).candidateValid).value).value,
      1,
    );
    const attempt = await f.manager.facts.read(
      'measurements',
      string(delivery.candidateMeasurementRef),
    );
    assert.equal(attempt.candidateRef, delivery.rankedCandidateRef);
    const details = object(
      await f.manager
        .artifactsFor(string(experiment.id))
        .readJson(string(object(attempt.profile).artifactRef)),
    );
    const replay = object(details.fullCall);
    assert.deepEqual(replay.invocationIds, ['call-0', 'call-1']);
    assert.equal(replay.precisionPassed, milliseconds !== null);
    assert.deepEqual(
      replay.samplesMs,
      milliseconds === null ? [] : Array(20).fill(milliseconds),
    );
    assert.equal(replay.meanMs, milliseconds);
    assert.equal(
      object(object(attempt.metrics).fullCallMeanMs).status,
      milliseconds === null ? 'unavailable' : 'available',
    );
    assert.equal(object(attempt.metrics).latencyMeanMs, undefined);
  });
}

function omitEvaluatorFormat(t: TestContext): void {
  const create = operatorbenchDefinition.create;
  t.mock.method(
    operatorbenchDefinition,
    'create',
    async (...args: Parameters<typeof create>) => {
      const operation = await create(...args);
      return {
        ...operation,
        async execute(...call: Parameters<typeof operation.execute>) {
          const output = await operation.execute(...call);
          if (output.action === 'evaluate') delete output.format;
          return output;
        },
      };
    },
  );
}

for (const format of ['ascendc', 'triton-ascend'] as const) {
  test(`operator search uses the ${format} Application when the evaluator omits format`, async (t) => {
    omitEvaluatorFormat(t);
    const f = await setup(t, {
      markers: ['fixture:latency=8'],
      maxAttempts: 1,
    });
    const recipe = object(parse(await readFile(f.recipePath, 'utf8')));
    object(object(recipe.application).config).format = format;
    await writeFile(f.recipePath, stringify(recipe));
    const experiment = await f.manager.run(f.recipePath, {
      id: 'evaluator-without-format',
    });
    const binding = object(object(experiment.recipe).application);
    assert.equal(object(binding.config).format, format);
    const output = object(experiment.output);
    const replays = (await f.manager.facts.list('calls')).filter(
      (call) =>
        call.bindingId === 'evaluator' &&
        object(call.input).action === 'full-call',
    );
    const delivery = object(output.delivery);
    assert.notEqual(
      delivery.rankedCandidateRef,
      object(experiment.application).initialCandidateRef,
    );
    assert.deepEqual(
      replays.map((call) => object(call.input).candidateRef).sort(),
      [
        object(experiment.application).initialCandidateRef,
        delivery.rankedCandidateRef,
      ].sort(),
    );
    assert.equal(output.finalValidity, 'valid');
  });
}

test('resuming a Triton search as Ascend C rejects reuse when the evaluator omits format', async (t) => {
  omitEvaluatorFormat(t);
  const f = await setup(t, { noIssues: true });
  const id = 'format-changed-on-retry';
  const records = f.manager.records(id);
  const write = records.write.bind(records);
  let interrupt = true;
  t.mock.method(records, 'write', async (...args: Parameters<typeof write>) => {
    if (
      interrupt &&
      args[0] === 'experiments' &&
      args[2].status === 'succeeded'
    ) {
      interrupt = false;
      throw new Error('Delivery publication interrupted');
    }
    return write(...args);
  });
  await assert.rejects(
    f.manager.run(f.recipePath, { id }),
    /Delivery publication interrupted/,
  );
  const lock = await f.manager.facts.read('definitions', id);
  const recipe = object(parse(await readFile(f.recipePath, 'utf8')));
  const application = object(object(recipe.application).config);
  application.format = 'ascendc';
  await writeFile(f.recipePath, stringify(recipe));
  await assert.rejects(
    f.manager.run(f.recipePath, { id, resume: true }),
    /format/i,
  );
  assert.equal(
    (await f.manager.facts.read('definitions', id)).digest,
    lock.digest,
  );

  const interrupted = await f.manager.get(id);
  const baseline = await f.manager.facts.read(
    'candidates',
    string(object(interrupted.application).initialCandidateRef),
  );
  application.format = 'triton-ascend';
  application.baseline = { artifactRef: baseline.artifactRef };
  await writeFile(f.recipePath, stringify(recipe));
  const resumed = await f.manager.run(f.recipePath, { id, resume: true });
  assert.equal(resumed.status, 'succeeded');
  assert.notEqual(object(resumed.output).delivery, null);
  assert.equal((await f.manager.facts.list('measurements')).length, 3);
});

test('an unavailable Ascend C delivery replay preserves the independently measured frozen baseline', async (t) => {
  const f = await setup(t, {
    markers: ['fixture:latency=8 fixture:full-unavailable'],
  });
  const recipe = object(parse(await readFile(f.recipePath, 'utf8')));
  object(object(recipe.application).config).format = 'ascendc';
  await writeFile(f.recipePath, stringify(recipe));
  const id = 'full-call-unavailable';
  await assert.rejects(
    f.manager.run(f.recipePath, { id }),
    /full-call infrastructure (failed|unknown)/i,
  );
  const experiment = await f.manager.get(id);
  assert.equal(experiment.status, 'failed');
  const partial = object(experiment.partialOutput);
  assert.equal(
    partial.bestCandidateRef,
    object(experiment.application).initialCandidateRef,
  );
  assert.equal(partial.finalDecisionRef, null);
  assert.equal(partial.finalValidity, null);
  const frozen = await f.manager.facts.read(
    'measurements',
    string(partial.bestMeasurementRef),
  );
  assert.equal(frozen.candidateRef, partial.bestCandidateRef);
  assert.equal(
    object(object(frozen.metrics).fullCallMeanMs).status,
    'available',
  );
  const failed = (await f.manager.facts.list('measurements')).filter(
    (m) => m.status === 'failed' || m.status === 'unknown',
  );
  assert.equal(failed.length, 1);
  const details = object(
    await f.manager
      .artifactsFor(id)
      .readJson(string(object(failed[0]!.profile).artifactRef)),
  );
  assert.equal(details.operation, 'full-call');
  assert.equal(
    object(object(failed[0]!.metrics).fullCallMeanMs).status,
    'unavailable',
  );
});

for (const unknown of [false, true]) {
  test(`Operator summary resume ${unknown ? 'blocks an unconfirmed Agent' : 'reuses a completed Agent'}`, async (t) => {
    let summaries = 0;
    const f = await setup(t, {
      markers: ['fixture:latency=8'],
      maxAttempts: 1,
      async summarize() {
        summaries++;
        if (unknown && summaries === 1)
          throw Object.assign(
            new Error('Summary Agent cleanup was unconfirmed'),
            {
              status: 'unknown',
            },
          );
        return { text: 'The fixture candidate improved measured latency.' };
      },
    });
    const id = 'summary-resume';
    const artifacts = f.manager.artifactsFor(id);
    const putJson = artifacts.putJson.bind(artifacts);
    let interrupt = !unknown;
    artifacts.putJson = async (value) => {
      if (
        interrupt &&
        value !== null &&
        typeof value === 'object' &&
        'schemaVersion' in value &&
        value.schemaVersion === 'rsi.operator-summary/v1'
      ) {
        interrupt = false;
        throw new Error('Operator summary publication interrupted');
      }
      return putJson(value);
    };

    await assert.rejects(
      f.manager.run(f.recipePath, { id }),
      unknown ? /cleanup was unconfirmed/ : /summary publication interrupted/,
    );
    assert.equal(summaries, 1);

    const resume = f.manager.run(f.recipePath, { id, resume: true });
    if (unknown) await assert.rejects(resume, /outcome remains unconfirmed/);
    else {
      const result = await resume;
      assert.equal(result.status, 'succeeded');
      const history = object(
        await f.manager
          .artifactsFor(id)
          .readJson(string(object(result.output).historyRef)),
      );
      assert.ok(Array.isArray(history.summaryRefs));
      assert.equal(history.summaryRefs.length, 1);
    }
    assert.equal(summaries, 1);
  });
}

test('operator delivery protects the full-call comparison across Recipe overrides', async (t) => {
  const f = await setup(t, {
    markers: ['fixture:latency=8 fixture:full-call=9'],
    maxAttempts: 1,
  });
  const raw = object(parse(await readFile(f.recipePath, 'utf8')));
  const bindings = object(raw.bindings);
  const load = () =>
    Recipe.fromJSON(raw, f.registry, { sourcePath: f.recipePath });
  const invalid: JsonObject[] = [
    { direction: 'maximize' },
    { metric: 'candidateValid' },
    { constraints: [] },
    { itemId: 'fixed' },
    { statistic: 'p99' },
    { tieBreak: 'retain-incumbent' },
  ];
  for (const config of invalid) {
    bindings.deliverySelector = { config };
    await assert.rejects(load(), /deliverySelector/);
  }
  bindings.deliverySelector = { plugin: 'selector.inference' };
  await assert.rejects(load(), /deliverySelector.*plugin/);
  bindings.deliverySelector = { config: { minRelativeImprovement: 0.15 } };
  await writeFile(f.recipePath, stringify(raw));
  const record = await f.manager.run(f.recipePath, { id: 'strict-delivery' });
  const output = object(record.output);
  assert.equal(object(output.delivery).accepted, false);
  assert.equal(
    output.bestCandidateRef,
    object(record.application).initialCandidateRef,
  );
});

for (const format of ['ascendc', 'triton-ascend'] as const) {
  test(`${format} operator search requires replay before the first evaluation`, async (t) => {
    const f = await setup(t, { format, maxAttempts: 1 });
    const file = join(f.root, 'example/task/task.json');
    const task = object(JSON.parse(await readFile(file, 'utf8')));
    delete task.replay;
    await writeFile(file, JSON.stringify(task));
    const id = 'missing-replay';
    await assert.rejects(f.manager.run(f.recipePath, { id }), /task\.replay/);
    const record = await f.manager.get(id);
    assert.equal(object(record.usage).evaluationRuns ?? 0, 0);
    assert.equal(f.requests.length, 0);
    assert.deepEqual(await f.manager.facts.list('measurements'), []);
  });
}

test('mixed case profiles and timings reach the search and summary agents', async (t) => {
  let round = 0;
  const f = await setup(t, {
    noIssues: true,
    format: 'ascendc',
    markers: ['fixture:latency=8'],
    budget: { evaluationRuns: 24 },
    async diagnoseMetrics(context, input) {
      const kernels = object(input.profile).kernels;
      assert.ok(Array.isArray(kernels));
      assert.match(String(object(kernels[0]).name), /wide \/ fixed/);
      assert.match(String(object(kernels.at(-1)).name), /tail \/ odd/);
      await context.callAgentTool(
        'submit_diagnosis',
        ++round === 1
          ? {
              status: 'hypothesis',
              category: 'vector',
              summary: 'Vector load across two shapes',
              reasoning: 'Measured activity warrants a controlled change',
              rootCause: 'Speculative vector overhead',
              recommendedFix: 'Hoist the invariant load',
              evidence: [object(object(input.evidenceGuide).example)],
            }
          : { status: 'no-new-hypothesis', reason: 'All fixtures checked.' },
      );
      return { text: '' };
    },
  });
  const taskPath = join(f.root, 'example/task/task.json');
  const task = object(JSON.parse(await readFile(taskPath, 'utf8')));
  task.cases = [
    { id: 'fixed', seed: 42, group: 'wide' },
    { id: 'odd', seed: 99, group: 'tail' },
  ];
  await writeFile(taskPath, JSON.stringify(task));
  const recipe = object(parse(await readFile(f.recipePath, 'utf8')));
  object(object(recipe.policy).config).caseIds = ['fixed', 'odd'];
  await writeFile(f.recipePath, stringify(recipe));
  const result = await f.manager.run(f.recipePath, { id: 'mixed' });
  assert.equal(result.status, 'succeeded');
  assert.equal(object(result.output).finalValidity, 'valid');
  assert.equal(round, 2);
  const next = f.requests.filter(
    (r) => r.input.stage === 'diagnose-metrics',
  )[1]!.input;
  assert.ok(Array.isArray(next.history));
  const evidence = object(object(object(next.history[0]).experience).evidence);
  assert.deepEqual(evidence.caseGroups, [
    {
      group: 'wide',
      cases: [
        {
          id: 'fixed',
          validationOnly: false,
          incumbentMs: 10,
          candidateMs: 8,
          passed: true,
        },
      ],
    },
    {
      group: 'tail',
      cases: [
        {
          id: 'odd',
          validationOnly: false,
          incumbentMs: 10,
          candidateMs: 8,
          passed: true,
        },
      ],
    },
  ]);
  const generate = f.requests.find((r) => r.input.stage === 'generate')!;
  const summary = f.requests.find((r) => r.input.stage === 'summarize')!;
  assert.ok(Array.isArray(generate.caseMetrics));
  assert.deepEqual(
    generate.caseMetrics.map((v) => object(v).id),
    ['fixed', 'odd'],
  );
  const cases = object(summary.input.caseMetrics);
  assert.deepEqual(cases.incumbent, generate.caseMetrics);
  assert.ok(Array.isArray(cases.candidate));
  assert.deepEqual(
    cases.candidate.map((v) => object(v).candidateMs),
    [8, 8],
  );
});
