import { prepareNodeFixture } from '../fixtures/operator-sdk/executable.js';
import {
  sdkProfileArtifactSkip,
  useOperatorSdkTestEnvironment,
} from '../fixtures/operator-sdk/environment.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, readFile, rm, writeFile } from 'node:fs/promises';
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
} from '../../src/contracts/index.js';
import { Recipe } from '../../src/runtime/loaders/recipe.js';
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
    noIssues?: boolean;
    maxAttempts?: number;
    repairLimit?: number;
    budget?: JsonObject;
    failSummary?: boolean;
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
    },
  };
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
    operations: 256,
    evaluationRuns: 14,
    modelCalls: 32,
    elapsedWallMs: 2400000,
    cleanupReserveMs: 60000,
    ...options.budget,
  };
  await writeFile(fixture.recipePath, stringify(recipe));
  const runtime = await createRuntime({ rootDirectory: fixture.root });
  t.after(() => runtime.dispose());
  const requests: {
    input: JsonObject;
    source: string;
    instructions: string;
  }[] = [];
  let generated = 0;
  const agent: OperationDefinition<AgentInput, AgentOutput, JsonObject> = {
    id: 'agent.operator-policy-fixture',
    contract: agentContract,
    configSchema: { type: 'object' },
    async create() {
      return {
        async execute(request, context): Promise<JsonObject> {
          const input = object(
            JSON.parse(
              await readFile(join(request.cwd, 'context/input.json'), 'utf8'),
            ),
          );
          requests.push({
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
          await context.charge('modelCalls', 1);
          const stage = input.stage;
          if (stage === 'diagnose')
            return {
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
            };
          if (stage === 'diagnose-metrics')
            return {
              status: 'hypothesis',
              category: 'vector',
              summary: 'Check the profiled vector operation',
              reasoning: 'The measured counter supports a bounded experiment',
              rootCause: 'The input expression repeats vector work',
              recommendedFix: 'Compute the repeated expression once',
              evidence: [object(object(input.evidenceGuide).example)],
            };
          if (stage === 'summarize') {
            if (options.failSummary) throw new Error('Fixture summary failure');
            return {
              explanation: 'Measured facts guide the next attempt',
              lessons: [
                { text: 'Measured fixture feedback', basis: 'hypothesis' },
              ],
              avoidPatterns: [
                { text: 'Repeat failed changes', basis: 'hypothesis' },
              ],
              tryPatterns: [
                {
                  text: 'Use another source-backed hypothesis',
                  basis: 'hypothesis',
                },
              ],
            };
          }
          const marker = options.markers?.[generated++];
          return {
            edits: marker
              ? [
                  {
                    path: string(input.sourcePath),
                    content: operatorFixtureSource(marker),
                  },
                ]
              : [],
            reason: 'Fixture source change',
          };
        },
        async dispose() {},
      };
    },
  };
  runtime.registry.registerOperation(agent);
  return { ...fixture, ...runtime, requests };
}

test('operator search shares its benchmark task and limits default Reflection edits to prompts', async (t) => {
  const f = await setup(t);
  const declaration = object(parse(await readFile(f.recipePath, 'utf8')));
  delete declaration.memory;
  delete declaration.reflection;
  const recipe = await Recipe.fromJSON(declaration, f.registry, {
    sourcePath: f.recipePath,
  });
  assert.equal(recipe.memory?.trigger.on, 'loop-iteration');
  assert.equal(recipe.memory?.evidenceView, 'training');
  assert.equal(recipe.reflection?.evidenceView, 'training');
  assert.equal(recipe.memory?.config.agentRef, 'agent');
  assert.equal(recipe.reflection?.config.agentRef, 'agent');
  assert.deepEqual(recipe.reflection?.targets, {
    proposer: { resources: ['/promptsDirectory'] },
    summarizer: { resources: ['/promptFile'] },
  });
  assert.equal(
    object(recipe.bindings.evaluator!.config.task).directory,
    object(recipe.bindings.proposer!.config.task).directory,
  );
  object(declaration.budget).operations = 1;
  await writeFile(f.recipePath, stringify(declaration));
  await assert.rejects(
    f.manager.run(f.recipePath, { id: 'default-evolution' }),
    /Budget exceeded: operations/,
  );
  const experiment = await f.manager.get('default-evolution');
  assert.ok(object(experiment.application).initialCandidateRef);
  const activation = await f.manager.facts.read(
    'activations',
    'default-evolution',
  );
  const initial = await f.manager.facts.read(
    'memory-revisions',
    string(object(activation.memory).ref),
  );
  assert.equal(initial.kind, 'initial');
  assert.equal(initial.sourceDirectory, null);
});
test('operator search inherits policy prompt paths while resolving recipe overrides from the recipe', async (t) => {
  const f = await setup(t);
  const recipe = await Recipe.load(f.recipePath, f.registry);
  assert.equal(
    recipe.bindings.proposer!.config.promptsDirectory,
    fileURLToPath(
      new URL('../../src/policies/operator-search/prompts', import.meta.url),
    ),
  );
  assert.equal(
    recipe.bindings.summarizer!.config.promptFile,
    fileURLToPath(
      new URL(
        '../../src/policies/operator-search/prompts/summarize.md',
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
  ['triton-ascend', 'prompts', 'GM round-trip consumer tracking'],
  ['ascendc', 'prompts-ascendc', 'AscendC programming constraints'],
] as const) {
  test(`${format} search locks and delivers the ngo-agent stage prompts`, async (t) => {
    const f = await setup(t, {
      markers: ['fixture:incorrect', 'fixture:latency=8'],
    });
    const declaration = object(parse(await readFile(f.recipePath, 'utf8')));
    object(object(declaration.application).config).format = format;
    if (!sdkProfileArtifactSkip) {
      Object.assign(object(object(declaration.policy).config), {
        metricsEnabled: true,
        maxRounds: 1,
      });
      const msprof = join(f.root, 'msprof.mjs');
      await copyFile(
        new URL('../fixtures/operator-sdk/msprof.mjs', import.meta.url),
        msprof,
      );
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
        msprofBin: await prepareNodeFixture(msprof),
      };
    }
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
        ...(sdkProfileArtifactSkip
          ? []
          : ['diagnose-metrics', 'generate-metrics', 'summarize']),
      ],
    );
    for (const { stage, instructions } of delivered) {
      const selected = await readFile(join(prompts, stage + '.md'), 'utf8');
      assert.ok(instructions.startsWith(selected.trimEnd()));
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
  assert.equal(output.finalTimingStable, true);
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
  assert.equal(object(experiment.usage).evaluationRuns, 6);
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
  assert.equal(object(result.usage).evaluationRuns, 2);
  assert.equal(object(result.usage).modelCalls, 1);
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
  assert.equal(object(result.usage).evaluationRuns, 2);
  assert.equal(object(result.usage).modelCalls, 7);
});

test('three attempts with three repairs stay within fourteen SDK runs and restart from entry source', async (t) => {
  const f = await setup(t, {
    markers: Array.from(
      { length: 12 },
      (_, i) => `fixture:incorrect # variant-${i}`,
    ),
  });
  const result = await f.manager.run(f.recipePath, { id: 'repair-ceiling' });
  const output = object(result.output);
  assert.deepEqual(
    (output.attempts as JsonObject[]).map((a) => [a.outcome, a.repairCount]),
    Array.from({ length: 3 }, () => ['verification-failed', 3]),
  );
  assert.equal(object(result.usage).evaluationRuns, 14);
  assert.equal(object(result.usage).modelCalls, 16);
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
    budget: { evaluationRuns: 22, modelCalls: 32 },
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
  assert.equal(object(result.usage).evaluationRuns, 22);
  const lastGeneration = f.requests
    .filter((request) => object(request.input).stage === 'generate')
    .at(-1)!;
  assert.equal(
    (object(lastGeneration.input).history as JsonObject[]).length,
    3,
  );
  const finalHistory = object(
    await f.manager.artifacts.readJson(string(output.historyRef)),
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
const latency = count === 2 ? 10 : Number(`,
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
  assert.equal(await readFile(counter, 'utf8'), '3');
  const callsBefore = await f.manager.facts.list('calls');
  await f.manager.run(f.recipePath, { id: 'unstable-final', resume: true });
  assert.deepEqual(await f.manager.facts.list('calls'), callsBefore);
  assert.equal(await readFile(counter, 'utf8'), '3');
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

test('Manager stops operator search at the shared model budget and releases acquired instances', async (t) => {
  const f = await setup(t, {
    markers: ['fixture:latency=8'],
    budget: { modelCalls: 1 },
  });
  await assert.rejects(
    f.manager.run(f.recipePath, { id: 'model-budget' }),
    /budget/i,
  );
  const experiment = await f.manager.get('model-budget');
  assert.equal(experiment.status, 'failed');
  assert.equal(object(experiment.usage).modelCalls, 1);
  assert.equal(object(experiment.usage).evaluationRuns, 1);
  assert.ok(
    (await f.manager.facts.list('instances')).every(
      (instance) => instance.status === 'released',
    ),
  );
  const calls = await f.manager.facts.list('calls');
  await assert.rejects(
    f.manager.run(f.recipePath, { id: 'model-budget', resume: true }),
    /Budget exceeded: modelCalls/,
  );
  for (const call of calls.filter((call) => call.status === 'succeeded'))
    assert.deepEqual(
      await f.manager.facts.read('calls', string(call.callId)),
      call,
    );
  assert.ok((await f.manager.facts.list('call-attempts')).length > 0);
  const retried = await f.manager.get('model-budget');
  assert.equal(retried.status, 'failed');
  assert.equal(object(retried.usage).modelCalls, 1);
  assert.equal(object(retried.usage).evaluationRuns, 1);
  const retryCalls = await f.manager.facts.list('calls');
  const completedCalls = (records: typeof calls) =>
    records.filter((call) => call.status === 'succeeded');
  assert.deepEqual(completedCalls(retryCalls), completedCalls(calls));
  assert.ok(
    (await f.manager.facts.list('instances')).every(
      (instance) => instance.status === 'released',
    ),
  );
});

test('budget failure delivers a materializable incumbent before its final assessment', async (t) => {
  const f = await setup(t, {
    markers: ['fixture:latency=8'],
    budget: { evaluationRuns: 2 },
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
    candidate.parentRef,
    object(record.application).initialCandidateRef,
  );
  assert.equal(measurement.candidateRef, candidate.ref);
  const exported = join(f.root, 'export');
  await f.manager.artifacts.materialize(
    string(candidate.artifactRef),
    exported,
  );
  assert.equal(
    await readFile(join(exported, 'input.py'), 'utf8'),
    operatorFixtureSource('fixture:latency=8'),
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
      await f.manager.artifacts.readJson(
        string(object(selected.provenance).artifactRef),
      ),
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
      await f.manager.artifacts.readJson(
        string(object(attempt.profile).artifactRef),
      ),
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
    await f.manager.artifacts.readJson(
      string(object(failed[0]!.profile).artifactRef),
    ),
  );
  assert.equal(details.operation, 'full-call');
  assert.equal(
    object(object(failed[0]!.metrics).fullCallMeanMs).status,
    'unavailable',
  );
});
