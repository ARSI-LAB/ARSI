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
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile, rm, cp, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import {
  defineContract,
  parseFileTree,
  agentContract,
  type RuntimeContext,
  type JsonObject,
  type AgentInput,
  type AgentOutput,
  type OperationDefinition,
  type OperatorProposerInput,
} from '../../src/contracts/index.js';
import { object, string } from '../../src/shared/json.js';
import { AgentOutputError } from '../../src/contracts/runtime/errors.js';
import { parseKernelExecution } from '../../src/plugins/shared/kernel-execution.js';
import { loadOperatorTask } from '../../src/plugins/shared/operator-task.js';
import { prepareOperatorCase } from '../../src/plugins/evaluator-operatorbench/kernel-input.js';
import { adaptSdkResult } from '../../src/plugins/evaluator-operatorbench/result.js';
import {
  readHistory,
  operatorScalar,
  priorHistory,
} from '../../src/plugins/shared/operator-attempt/service.js';
import {
  configSchema,
  type OperatorProposerConfig,
} from '../../src/plugins/proposer-operator/schema.js';
import { Recipe } from '../../src/runtime/loaders/recipe.js';
import { parseConfig } from '../../src/shared/schema.js';
import {
  prepareOperatorProposerFixture,
  operatorFixtureSource,
} from '../fixtures/operator-proposer/setup.js';
import { loadOperatorRuntime } from '../fixtures/operator-proposer/runtime.js';

const { createRuntime, createOperatorProposer } = await loadOperatorRuntime();
useOperatorSdkTestEnvironment();

type OperatorProject = {
  input: JsonObject;
  source: string;
  instructions: string;
};

async function setup(
  scenario: (
    context: RuntimeContext,
    requests: OperatorProject[],
  ) => Promise<JsonObject>,
  noIssues = false,
  options: {
    fileEditor?: (request: AgentInput) => Promise<AgentOutput>;
    failSummary?: boolean;
    initialValid?: boolean;
    noChange?: boolean;
    sourcePath?: string;
    bundle?: boolean;
    outputSource?: string;
    outputReason?: string;
    metrics?: boolean;
    hardwareText?: string;
    invalidMetrics?: boolean;
    invalidFirstDiagnosis?: boolean;
    structuralDiagnosis?: boolean;
    noMetricsHypothesis?: boolean;
    summaryBasis?: 'evaluation' | 'agent-report' | 'hypothesis';
    historyWindow?: number;
    invalidSummary?: boolean;
    promptsDirectory?: string;
    editRejection?: { stage: 'generate' | 'repair'; error: Error };
    invalidEdits?: 'generate' | 'repair';
  } = {},
) {
  const fixture = await prepareOperatorProposerFixture(options.sourcePath);
  if (options.bundle) {
    await writeFile(
      join(fixture.root, 'example/baseline/tiling.py'),
      'BLOCK = 32\n',
    );
    await writeFile(
      join(fixture.root, 'example/baseline/settings.json'),
      '{}\n',
    );
    await writeFile(
      join(fixture.root, 'example/target.yaml'),
      stringify({
        schemaVersion: 'rsi.target/v1',
        id: 'bundle',
        entries: [
          {
            path: 'tiling.py',
            kind: 'file',
            description: 'tiling',
            changes: ['modify'],
          },
        ],
      }),
    );
  }
  const runtime = await createRuntime({ rootDirectory: fixture.root });
  const requests: OperatorProject[] = [];
  let generation = 0;
  const agent: OperationDefinition<AgentInput, AgentOutput, JsonObject> = {
    id: 'agent.operator-test',
    contract: agentContract,
    configSchema: { type: 'object' },
    async create() {
      return {
        async execute(request, context): Promise<AgentOutput> {
          if (options.fileEditor) return options.fileEditor(request);
          const input = object(
            JSON.parse(
              await readFile(join(request.cwd, 'context/input.json'), 'utf8'),
            ),
          );
          requests.push({
            input,
            source: await readFile(
              join(request.cwd, 'context/sources', string(input.sourcePath)),
              'utf8',
            ),
            instructions: await readFile(
              join(request.cwd, 'AGENTS.md'),
              'utf8',
            ),
          });
          const stage = input.stage;
          if (stage === 'generate' || stage === 'repair') {
            assert.equal(request.tools, undefined);
            assert.deepEqual(request.capture, ['candidate']);
          } else {
            assert.deepEqual(
              request.tools?.map(({ name }) => name),
              [stage === 'summarize' ? 'register_insight' : 'submit_diagnosis'],
            );
            assert.equal(request.capture, undefined);
          }
          if (stage === 'diagnose-metrics') {
            if (options.invalidMetrics) {
              await assert.rejects(
                context.callAgentTool('submit_diagnosis', { invalid: true }),
              );
              return { text: 'No diagnosis submitted.' };
            }
            await context.callAgentTool(
              'submit_diagnosis',
              options.noMetricsHypothesis
                ? {
                    status: 'no-new-hypothesis',
                    reason: 'No distinct testable transformation remains',
                  }
                : {
                    status: 'hypothesis',
                    category: 'vector',
                    summary: 'Measured vector activity',
                    reasoning: 'Use the visible scalar work as one hypothesis',
                    rootCause: 'Scalar overhead is a hypothesis',
                    recommendedFix: 'Hoist invariant scalar work',
                    evidence: [object(input.evidenceGuide).example],
                  },
            );
            return { text: 'Analyzed the measured profile.' };
          }
          if (stage === 'diagnose') {
            const invalid =
              options.invalidFirstDiagnosis &&
              !object(input.baseline).previousAnalysisRef;
            const submitted = context.callAgentTool('submit_diagnosis', {
              issues: noIssues
                ? []
                : [
                    {
                      issue_type: 'loop_invariant_hoisting',
                      issue_summary: 'Invariant expression inside loop',
                      problematic_code: [
                        invalid ? 'absent source snippet' : '        y = x + 1',
                      ],
                      evidence: ['x does not change in the visible loop'],
                    },
                    ...(options.structuralDiagnosis
                      ? [
                          {
                            issue_type: 'work_decomposition',
                            issue_summary: 'Change the unit of work',
                            problematic_code: ['    for i in range(2):'],
                            evidence: ['The loop owns the entire output'],
                          },
                          {
                            issue_type: 'core_partition',
                            issue_summary: 'Distribute work across cores',
                            problematic_code: ['    for i in range(2):'],
                            evidence: ['Both iterations run in one loop'],
                          },
                        ]
                      : []),
                  ],
            });
            if (invalid)
              await assert.rejects(submitted, /snippet does not occur/);
            else await submitted;
            return { text: 'Reviewed the source.' };
          }
          if (stage === 'summarize' && options.invalidSummary)
            return { text: '' };
          if (stage === 'summarize' && options.failSummary)
            throw new Error('Fixture summary model failed');
          if (stage === 'summarize') {
            const basis = options.summaryBasis ?? 'hypothesis';
            const lesson = context.callAgentTool('register_insight', {
              category: 'lesson',
              text: 'Use one hypothesis',
              basis,
            });
            if (
              basis === 'evaluation' &&
              Array.isArray(input.measurementRefs) &&
              !input.measurementRefs.length
            )
              await assert.rejects(lesson, /evaluation.*measurement/i);
            else await lesson;
            await context.callAgentTool('register_insight', {
              category: 'avoid',
              text: 'Previously reported change',
              basis: 'agent-report',
            });
            await context.callAgentTool('register_insight', {
              category: 'try',
              text: 'Try another source-backed change',
              basis: 'hypothesis',
            });
            return {
              text: 'Observed attempt facts; cause remains a hypothesis',
            };
          }
          if (stage === options.editRejection?.stage) {
            await Promise.resolve();
            throw options.editRejection.error;
          }
          if (stage === options.invalidEdits) {
            await Promise.resolve();
            await writeFile(
              join(request.cwd, 'candidate/input.py'),
              'unauthorized replacement',
            );
            return { text: 'Attempted an unauthorized source change' };
          }
          const marker =
            options.metrics && options.initialValid
              ? `fixture:latency=${9 - generation++}`
              : stage === 'repair'
                ? 'fixture:latency=12'
                : generation++ === 0 && !options.initialValid
                  ? 'fixture:incorrect'
                  : 'fixture:latency=8';
          if (!options.noChange)
            await writeFile(
              join(
                request.cwd,
                'candidate',
                options.bundle ? 'tiling.py' : string(input.sourcePath),
              ),
              options.outputSource ??
                (options.bundle
                  ? 'BLOCK = 64\n'
                  : operatorFixtureSource(marker)),
            );
          return { text: options.outputReason ?? `Changed ${marker}` };
        },
        async dispose() {},
      };
    },
  };
  runtime.registry.registerOperation(agent);
  const driverContract = defineContract({
    id: 'contract.operator-driver',
    input_schema: { type: 'object' },
    output_schema: { type: 'object' },
  });
  runtime.registry.registerOperation({
    id: 'operator.driver',
    contract: driverContract,
    configSchema: { type: 'object' },
    async create() {
      return {
        async execute(_input, context) {
          return scenario(context, requests);
        },
        async dispose() {},
      };
    },
  });
  const policyPath = join(fixture.root, 'policy.yaml');
  await writeFile(
    policyPath,
    stringify({
      schemaVersion: 'rsi.policy/v1',
      id: 'test.operator-driver',
      input_schema: { type: 'object' },
      output_schema: { type: 'object' },
      require: {
        driver: { contract: 'contract.operator-driver' },
        evaluator: { contract: 'contract.operatorbench' },
        selector: { contract: 'contract.selector-metrics' },
        proposer: {
          contract: options.fileEditor
            ? 'contract.proposer'
            : 'contract.proposer-operator',
        },
        summarizer: { contract: 'contract.summarizer-operator' },
        agent: { contract: 'contract.agent' },
      },
      state_schema: { type: 'object', additionalProperties: false },
      state: {},
      steps: [{ id: 'run', type: 'invoke', use: 'driver', with: {} }],
      output: '${{ steps.run.output }}',
    }),
  );
  runtime.registry.registerPolicy('test.operator-driver', policyPath);
  const recipe = object(parse(await readFile(fixture.recipePath, 'utf8')));
  recipe.policy = { id: 'test.operator-driver' };
  const bindings = object(recipe.bindings);
  bindings.driver = { plugin: 'operator.driver', config: {} };
  bindings.agent = { plugin: agent.id, config: {} };
  bindings.summarizer = {
    plugin: 'summarizer.operator',
    config: {
      agentRef: 'agent',
      promptFile: fileURLToPath(
        new URL(
          '../../src/policies/operator-search/prompts-triton/summarize.md',
          import.meta.url,
        ),
      ),
    },
  };
  bindings.proposer = {
    plugin: 'proposer.operator',
    config: {
      agentRef: 'agent',
      promptsDirectory:
        options.promptsDirectory ??
        fileURLToPath(
          new URL(
            '../../src/policies/operator-search/prompts-triton/',
            import.meta.url,
          ),
        ),
      task: { directory: join(fixture.root, 'example/task') },
      embedding: {
        python: fixture.embeddingPython,
        resourcesDirectory: fixture.resourcesDirectory,
        retrievalScript: fixture.retrievalScript,
        modelDirectory: fixture.modelDirectory,
        identityFile: fixture.identityFile,
      },
    },
  };
  if (options.fileEditor) {
    const prompt = join(fixture.root, 'file-editor.md');
    await writeFile(prompt, 'Edit the authorized kernel source directly.');
    bindings.proposer = {
      plugin: 'proposer.agent',
      config: { agentRef: 'agent', prompt },
    };
  }
  if (options.historyWindow !== undefined)
    object(object(bindings.proposer).config).historyWindow =
      options.historyWindow;
  if (options.metrics) {
    const evaluator = object(object(bindings.evaluator).config);
    object(object(evaluator.benchmark).config).profiling = {
      enabled: false,
      cacheEnabled: false,
      warmup: 25,
      msprofBin: await prepareFixtureProfiler(fixture.root),
      maxAttempts: 1,
      attemptTimeoutSeconds: 10,
    };
  }
  if (options.hardwareText !== undefined) {
    const hardware = join(fixture.root, 'hardware-context.md');
    await writeFile(hardware, options.hardwareText);
    object(object(bindings.proposer).config).hardwareContextFile = hardware;
  }
  recipe.budget = {
    operations: 256,
    evaluationRuns: 14,
    elapsedWallMs: 2400000,
    cleanupReserveMs: 60000,
  };
  await writeFile(fixture.recipePath, stringify(recipe));
  return {
    ...fixture,
    runtime,
    requests,
    async dispose() {
      await runtime.dispose();
      await rm(fixture.root, { recursive: true, force: true });
    },
  };
}

async function baseline(context: RuntimeContext) {
  const entry = string(
    (await context.applicationMetadata()).initialCandidateRef,
  );
  const evaluated = object(
    await context.invoke('evaluator', {
      action: 'evaluate',
      candidateRef: entry,
      caseIds: ['fixed'],
    }),
  );
  return { entry, baselineRef: string(evaluated.measurementRef) };
}

test('a generic proposer batch edit reaches the kernel evaluator while the parent retains its original value', async (t) => {
  const source = (value: number) =>
    `FIXTURE_LATENCY_MS = ${value}\ndef kernel_function(x):\n    return x\n`;
  const fixture = await setup(
    async (context) => {
      const { entry, baselineRef } = await baseline(context);
      const proposal = object(
        await context.invoke('proposer', {
          parent: entry,
          goal: 'Change the kernel fixture value.',
          evidenceRefs: [baselineRef],
          editConstraints: { allowedPaths: ['kernel.py'] },
          maxCandidates: 2,
        }),
      );
      assert.equal(proposal.status, 'batch');
      assert.ok(Array.isArray(proposal.candidates));
      assert.equal(proposal.candidates.length, 1);
      const child = await context.readCandidate(
        string(object(proposal.candidates[0]).candidateRef),
      );
      assert.equal(child.parentRef, entry);
      const parent = await context.readCandidate(entry);
      assert.notEqual(child.artifactRef, parent.artifactRef);
      for (const [candidate, value] of [
        [child, 7],
        [parent, 13],
      ] as const) {
        const files = parseFileTree(
          await context.artifacts.readJson(candidate.artifactRef),
        ).files;
        const kernel = files.find((file) => file.path === 'kernel.py');
        assert.ok(kernel);
        assert.equal(
          Buffer.from(kernel.base64, 'base64').toString('utf8'),
          source(value),
        );
        const evaluation = object(
          await context.invoke('evaluator', {
            action: 'evaluate',
            candidateRef: candidate.ref,
            caseIds: ['fixed'],
          }),
        );
        const measurement = await context.readMeasurement(
          string(evaluation.measurementRef),
        );
        assert.equal(measurement.candidateRef, candidate.ref);
        assert.equal(operatorScalar(measurement, 'latencyMeanMs'), value);
      }
      assert.equal(
        operatorScalar(
          await context.readMeasurement(baselineRef),
          'latencyMeanMs',
        ),
        13,
      );
      return proposal;
    },
    false,
    {
      sourcePath: 'kernel.py',
      async fileEditor(request) {
        assert.deepEqual(request.capture, ['candidates/01', 'candidates/02']);
        const kernel = join(request.cwd, 'candidates/01/kernel.py');
        assert.equal(await readFile(kernel, 'utf8'), source(13));
        await writeFile(kernel, source(7));
        return { text: 'Changed the first candidate.' };
      },
    },
  );
  t.after(() => fixture.dispose());
  await writeFile(join(fixture.root, 'example/baseline/kernel.py'), source(13));
  const result = await fixture.runtime.manager.run(fixture.recipePath, {
    id: 'kernel-value-delivery',
  });
  assert.equal(result.status, 'succeeded');
});

test('operator reads the declared bundle and edits a helper while the entry stays read-only', async (t) => {
  const fixture = await setup(
    async (context, requests) => {
      const { entry, baselineRef } = await baseline(context);
      const proposal = object(
        await context.invoke('proposer', {
          action: 'propose',
          phase: 'static',
          entryCandidateRef: entry,
          baselineMeasurementRef: baselineRef,
          attempt: 1,
          goal: 'Optimize tiling',
          analysisRef: null,
          historyRef: null,
        }),
      );
      assert.equal(proposal.status, 'created');
      assert.deepEqual(requests.at(-1)?.input.editablePaths, ['tiling.py']);
      assert.deepEqual(requests.at(-1)?.input.sourceFiles, [
        'input.py',
        'settings.json',
        'tiling.py',
      ]);
      const candidate = await context.readCandidate(
        string(proposal.candidateRef),
      );
      const space = await context.workspaces.create(candidate.artifactRef);
      try {
        assert.equal(
          await readFile(join(space.directory, 'input.py'), 'utf8'),
          fixture.entrySource,
        );
        assert.equal(
          await readFile(join(space.directory, 'tiling.py'), 'utf8'),
          'BLOCK = 64\n',
        );
      } finally {
        await context.workspaces.release(space.ref);
      }
      return proposal;
    },
    false,
    { bundle: true, initialValid: true },
  );
  t.after(() => fixture.dispose());
  const result = await fixture.runtime.manager.run(fixture.recipePath, {
    id: 'operator-bundle',
  });
  assert.equal(result.status, 'succeeded', JSON.stringify(result));
});

test('helper-only candidates retain comparison conditions and profile the matching bundle', async (t) => {
  const fixture = await setup(
    async (context) => {
      const { entry, baselineRef } = await baseline(context);
      const proposal = object(
        await context.invoke('proposer', {
          action: 'propose',
          phase: 'static',
          entryCandidateRef: entry,
          baselineMeasurementRef: baselineRef,
          attempt: 1,
          goal: 'Tune helper',
          analysisRef: null,
          historyRef: null,
        }),
      );
      const candidateRef = string(proposal.candidateRef);
      const evaluated = object(
        await context.invoke('evaluator', {
          action: 'evaluate',
          candidateRef,
          caseIds: ['fixed'],
        }),
      );
      const before = await context.readMeasurement(baselineRef);
      const after = await context.readMeasurement(
        string(evaluated.measurementRef),
      );
      assert.equal(before.comparisonKey, after.comparisonKey);
      const provenance = async (measurement: JsonObject) =>
        object(
          await context.artifacts.readJson(
            string(object(measurement.provenance).artifactRef),
          ),
        );
      const original = await provenance(before);
      const changed = await provenance(after);
      assert.equal(original.sourceDigest, changed.sourceDigest);
      assert.notEqual(original.sourceBundleDigest, changed.sourceBundleDigest);
      const native = object(
        await context.artifacts.readJson(string(after.diagnosticsRef)),
      );
      await context.withInstance(candidateRef, 'kernel-source', async (raw) => {
        const prepared = await prepareOperatorCase({
          task: await loadOperatorTask(join(fixture.root, 'example/task')),
          selected: { id: 'fixed', seed: 42 },
          execution: parseKernelExecution(raw),
          manifest: join(context.directory, 'lock-check/manifest.json'),
          operation: 'evaluate',
          editablePaths: ['tiling.py'],
        });
        const altered = structuredClone(native);
        const files = object(object(object(altered.snapshot).run).source).files;
        assert.ok(Array.isArray(files));
        const helper = files
          .map((value) => object(value))
          .find((file) => file.path === 'data/candidate/tiling.py');
        assert.ok(helper);
        helper.sha256 = '0'.repeat(64);
        assert.throws(
          () => adaptSdkResult(altered, prepared),
          /source inventory identity mismatch/,
        );
      });
      await t.test('profiles the evaluated source bundle', async () => {
        const profiled = object(
          await context.invoke('evaluator', {
            action: 'profile',
            candidateRef,
            caseIds: ['fixed'],
            assessmentMeasurementRef: after.ref,
          }),
        );
        assert.equal(profiled.collectionStatus, 'completed');
        const measurement = await context.readMeasurement(
          string(profiled.measurementRef),
        );
        const details = object(
          await context.artifacts.readJson(
            string(object(measurement.profile).artifactRef),
          ),
        );
        assert.equal(details.sourceBundleDigest, changed.sourceBundleDigest);
        const members = object(
          object(object(details.profile).metadata).sources,
        ).candidateFiles;
        assert.ok(Array.isArray(members));
        assert.deepEqual(
          members.map((value) => object(value).path),
          ['input.py', 'settings.json', 'tiling.py'],
        );
        assert.equal(
          object(members[2]).sha256,
          createHash('sha256').update('BLOCK = 64\n').digest('hex'),
        );
      });
      return proposal;
    },
    false,
    { bundle: true, initialValid: true, metrics: true },
  );
  t.after(() => fixture.dispose());
  const result = await fixture.runtime.manager.run(fixture.recipePath, {
    id: 'bundle-profile',
  });
  assert.equal(result.status, 'succeeded');
});

test('standalone summaries preserve the complete rationale after proposal resources become unavailable', async (t) => {
  const promptsDirectory = await mkdtemp(
    join(tmpdir(), 'summary-without-proposer-'),
  );
  t.after(() => rm(promptsDirectory, { recursive: true, force: true }));
  await cp(
    new URL(
      '../../src/policies/operator-search/prompts-triton/',
      import.meta.url,
    ),
    promptsDirectory,
    { recursive: true },
  );
  const rationale =
    'Detailed invariant evidence. '.repeat(200) + 'Final rationale detail.';
  const fixture = await setup(
    async (context, requests) => {
      const { entry, baselineRef } = await baseline(context);
      const proposal = object(
        await context.invoke('proposer', {
          action: 'propose',
          phase: 'static',
          entryCandidateRef: entry,
          baselineMeasurementRef: baselineRef,
          attempt: 1,
          goal: 'Preserve all supported rationale',
          analysisRef: null,
          historyRef: null,
        }),
      );
      assert.equal(proposal.status, 'no-change');
      await rm(join(promptsDirectory, 'generate.md'));
      await rm(fixture.resourcesDirectory, { recursive: true });
      const summary = object(
        await context.invoke('summarizer', {
          action: 'summarize',
          actions: [proposal],
          phase: 'static',
          entryCandidateRef: entry,
          analysisRef: proposal.analysisRef,
          historyRef: null,
          attempt: 1,
          candidateRefs: [entry],
          measurementRefs: [],
          decisionRef: null,
          outcome: 'no-change',
        }),
      );
      const history = await readHistory(string(summary.historyRef), context);
      assert.equal(history.summaries[0]!.actionSummary, rationale);
      const summaryRequest = requests.find(
        (request) => object(request.input).stage === 'summarize',
      )!;
      assert.equal(object(summaryRequest.input).actionSummary, rationale);
      return summary;
    },
    false,
    { noChange: true, outputReason: rationale, promptsDirectory },
  );
  t.after(() => fixture.dispose());
  assert.equal(
    (
      await fixture.runtime.manager.run(fixture.recipePath, {
        id: 'complete-static-rationale',
      })
    ).status,
    'succeeded',
  );
  const calls = await fixture.runtime.manager.facts.list('calls');
  assert.deepEqual(
    calls
      .filter((call) => call.bindingId === '_application')
      .map((call) => object(call.input).action)
      .filter((action) => action === 'validate' || action === 'commit'),
    [],
  );
});

test('the summarizer rejects a measurement belonging to the parent instead of the proposed candidate', async (t) => {
  const fixture = await setup(async (context) => {
    const { entry, baselineRef } = await baseline(context);
    const proposal = object(
      await context.invoke('proposer', {
        action: 'propose',
        phase: 'static',
        entryCandidateRef: entry,
        baselineMeasurementRef: baselineRef,
        analysisRef: null,
        historyRef: null,
        attempt: 1,
        goal: 'Optimize',
      }),
    );
    assert.equal(proposal.status, 'created');
    return object(
      await context.invoke('summarizer', {
        action: 'summarize',
        actions: [proposal],
        phase: 'static',
        entryCandidateRef: entry,
        analysisRef: proposal.analysisRef,
        historyRef: null,
        attempt: 1,
        candidateRefs: [proposal.candidateRef],
        measurementRefs: [baselineRef],
        decisionRef: null,
        outcome: 'verification-failed',
      }),
    );
  });
  t.after(() => fixture.dispose());
  await assert.rejects(
    fixture.runtime.manager.run(fixture.recipePath, {
      id: 'foreign-assessment',
    }),
    /assessment candidate, source or cleanup mismatch/,
  );
  assert.ok(
    fixture.requests.every((request) => request.input.stage !== 'summarize'),
  );
});

test('operator generation receives configured prompts and rejects analysis after prompt changes', async (t) => {
  const promptsDirectory = await mkdtemp(join(tmpdir(), 'operator-prompts-'));
  t.after(() => rm(promptsDirectory, { recursive: true, force: true }));
  await cp(
    new URL(
      '../../src/policies/operator-search/prompts-triton/',
      import.meta.url,
    ),
    promptsDirectory,
    { recursive: true },
  );
  const generate = join(promptsDirectory, 'generate.md');
  await writeFile(generate, 'Configured generation sentinel\n');
  const fixture = await setup(
    async (context, requests) => {
      const { entry, baselineRef } = await baseline(context);
      const input: OperatorProposerInput = {
        action: 'propose',
        phase: 'static',
        entryCandidateRef: entry,
        baselineMeasurementRef: baselineRef,
        attempt: 1,
        goal: 'Use configured prompts',
        analysisRef: null,
        historyRef: null,
      };
      const first = object(await context.invoke('proposer', input));
      assert.equal(first.status, 'created');
      assert.ok(
        requests[1]!.instructions.startsWith(
          'Configured generation sentinel\n',
        ),
      );
      await writeFile(generate, 'Changed generation sentinel\n');
      const configured = await Recipe.load(
        fixture.recipePath,
        fixture.runtime.registry,
      );
      const operation = await createOperatorProposer(
        parseConfig<OperatorProposerConfig>(
          configSchema,
          configured.bindings.proposer!.config,
        ),
        context,
      );
      try {
        await assert.rejects(
          operation.execute(
            { ...input, analysisRef: string(first.analysisRef) },
            context,
          ),
          /identity.*mismatch/i,
        );
      } finally {
        await operation.dispose();
      }
      assert.equal(requests.length, 2);
      return first;
    },
    false,
    { initialValid: true, promptsDirectory },
  );
  t.after(() => fixture.dispose());
  const result = await fixture.runtime.manager.run(fixture.recipePath, {
    id: 'configured-prompts',
  });
  assert.equal(result.status, 'succeeded');
});

for (const scenario of [
  { name: 'revised prompt', revise: true, incomplete: false, legacy: false },
  {
    name: 'incomplete diagnosis',
    revise: false,
    incomplete: true,
    legacy: false,
  },
  {
    name: 'legacy incomplete diagnosis with revised prompt',
    revise: true,
    incomplete: true,
    legacy: true,
  },
])
  test(`static search refreshes diagnosis after ${scenario.name} and retains prior evidence`, async (t) => {
    const promptsDirectory = await mkdtemp(
      join(tmpdir(), 'operator-revision-'),
    );
    t.after(() => rm(promptsDirectory, { recursive: true, force: true }));
    await cp(
      new URL(
        '../../src/policies/operator-search/prompts-triton/',
        import.meta.url,
      ),
      promptsDirectory,
      { recursive: true },
    );
    const fixture = await setup(
      async (context, requests) => {
        const { entry, baselineRef } = await baseline(context);
        const input = {
          action: 'propose',
          phase: 'static',
          entryCandidateRef: entry,
          baselineMeasurementRef: baselineRef,
          goal: 'Optimize',
          attempt: 1,
          analysisRef: null,
          historyRef: null,
        } as const;
        const first = object(await context.invoke('proposer', input));
        assert.equal(
          first.status,
          scenario.incomplete ? 'failed' : 'no-change',
        );
        if (scenario.legacy) {
          const draft = object(
            await context.artifacts.readJson(string(first.analysisRef)),
          );
          assert.equal(draft.diagnosisComplete, false);
          delete draft.nonPromptResourcesDigest;
          first.analysisRef = await context.artifacts.putJson(draft);
        }
        const summarize = (
          proposal: JsonObject,
          attempt: number,
          historyRef: string | null,
        ) =>
          context.invoke('summarizer', {
            action: 'summarize',
            phase: 'static',
            actions: [proposal],
            entryCandidateRef: entry,
            analysisRef: proposal.analysisRef,
            historyRef,
            attempt,
            candidateRefs: [entry],
            measurementRefs: [],
            decisionRef: null,
            outcome:
              proposal.status === 'failed' ? 'proposal-failed' : 'no-change',
          });
        const history = object(await summarize(first, 1, null));
        const marker = 'Revised diagnosis instructions';
        if (scenario.revise)
          await writeFile(join(promptsDirectory, 'diagnose.md'), marker);
        const configured = await Recipe.load(
          fixture.recipePath,
          fixture.runtime.registry,
        );
        const proposer = await createOperatorProposer(
          parseConfig<OperatorProposerConfig>(
            configSchema,
            configured.bindings.proposer!.config,
          ),
          context,
        );
        try {
          const next = object(
            await proposer.execute(
              {
                ...input,
                attempt: 2,
                analysisRef: string(first.analysisRef),
                historyRef: string(history.historyRef),
              },
              context,
            ),
          );
          assert.equal(next.status, 'no-change');
          assert.notEqual(next.analysisRef, first.analysisRef);
          const diagnoses = requests.filter(
            (request) => request.input.stage === 'diagnose',
          );
          assert.ok(diagnoses.length >= 2);
          assert.equal(
            diagnoses.filter(
              ({ input }) =>
                object(input.baseline).previousAnalysisRef ===
                first.analysisRef,
            ).length,
            1,
          );
          if (scenario.revise)
            assert.ok(diagnoses.at(-1)!.instructions.startsWith(marker));
          const final = object(
            await summarize(next, 2, string(history.historyRef)),
          );
          const loaded = await readHistory(string(final.historyRef), context);
          assert.deepEqual(
            loaded.summaries.map((s) => s.analysisRef),
            [first.analysisRef, next.analysisRef],
          );
          return final;
        } finally {
          await proposer.dispose();
        }
      },
      false,
      {
        noChange: true,
        promptsDirectory,
        invalidFirstDiagnosis: scenario.incomplete,
      },
    );
    t.after(() => fixture.dispose());
    assert.equal(
      (
        await fixture.runtime.manager.run(fixture.recipePath, {
          id: 'revised-static-prompts',
        })
      ).status,
      'succeeded',
    );
  });

test('operator Proposer repairs a failed multi-file candidate and delivers the measured summary to a fresh entry proposal', async (t) => {
  const fixture = await setup(
    async (context, requests) => {
      const { entry, baselineRef } = await baseline(context);
      const first = object(
        await context.invoke('proposer', {
          action: 'propose',
          phase: 'static',
          entryCandidateRef: entry,
          baselineMeasurementRef: baselineRef,
          attempt: 1,
          goal: 'Optimize',
          analysisRef: null,
          historyRef: null,
        }),
      );
      assert.equal(first.status, 'created');
      const failed = object(
        await context.invoke('evaluator', {
          action: 'evaluate',
          candidateRef: first.candidateRef,
          caseIds: ['fixed'],
        }),
      );
      const repaired = object(
        await context.invoke('proposer', {
          action: 'repair',
          phase: 'static',
          failedCandidateRef: first.candidateRef,
          measurementRef: failed.measurementRef,
          analysisRef: first.analysisRef,
          historyRef: null,
          attempt: 1,
          repairIndex: 1,
          goal: 'Repair',
        }),
      );
      const measured = object(
        await context.invoke('evaluator', {
          action: 'evaluate',
          candidateRef: repaired.candidateRef,
          caseIds: ['fixed'],
        }),
      );
      const decision = object(
        await context.invoke('selector', {
          incumbentMeasurementRef: baselineRef,
          candidateMeasurementRef: measured.measurementRef,
        }),
      );
      const summary = object(
        await context.invoke('summarizer', {
          action: 'summarize',
          actions: [first, repaired],
          phase: 'static',
          entryCandidateRef: entry,
          analysisRef: first.analysisRef,
          historyRef: null,
          attempt: 1,
          candidateRefs: [first.candidateRef, repaired.candidateRef],
          measurementRefs: [failed.measurementRef, measured.measurementRef],
          decisionRef: decision.decisionRef,
          outcome: 'verified-no-gain',
        }),
      );
      const history = await readHistory(string(summary.historyRef), context);
      assert.equal(history.summaries[0]!.facts.candidateMs, 12);
      const next = object(
        await context.invoke('proposer', {
          action: 'propose',
          phase: 'static',
          entryCandidateRef: entry,
          baselineMeasurementRef: baselineRef,
          attempt: 2,
          goal: 'Optimize differently',
          analysisRef: first.analysisRef,
          historyRef: summary.historyRef,
        }),
      );
      assert.equal(next.status, 'created');
      assert.deepEqual(
        requests.map((request) => object(request.input).stage),
        ['diagnose', 'generate', 'repair', 'summarize', 'generate'],
      );
      const nextInput = object(requests[4]!.input);
      assert.match(JSON.stringify(nextInput.history), /Use one hypothesis/);
      assert.match(JSON.stringify(nextInput.history), /candidateMs.*12/);
      assert.equal(
        requests[4]!.source,
        operatorFixtureSource('fixture:latency=10'),
      );
      assert.equal(
        requests[2]!.source,
        operatorFixtureSource('fixture:incorrect'),
      );
      assert.match(
        JSON.stringify(object(requests[2]!.input).evidence),
        /KERNEL_CONTRACT_FAILED/,
      );
      const child = await context.readCandidate(string(next.candidateRef));
      assert.equal(child.parentRef, entry);
      for (const request of requests) {
        assert.equal(request.input.sourcePath, 'kernels/transpose[0].py');
        assert.deepEqual(request.input.sourceFiles, [
          'kernels/constants.py',
          'kernels/transpose[0].py',
        ]);
      }
      return { ...next, historyRef: summary.historyRef };
    },
    false,
    { sourcePath: 'kernels/transpose[0].py' },
  );
  t.after(() => fixture.dispose());
  await writeFile(
    join(fixture.root, 'example/baseline/kernels/constants.py'),
    'BLOCK = 32\n',
  );
  const result = await fixture.runtime.manager.run(fixture.recipePath, {
    id: 'operator-actions',
  });
  assert.equal(result.status, 'succeeded');
  const before = {
    calls: await fixture.runtime.manager.facts.list('calls'),
    usage: result.usage,
  };
  const resumed = await fixture.runtime.manager.run(fixture.recipePath, {
    id: 'operator-actions',
    resume: true,
  });
  assert.deepEqual(resumed.usage, before.usage);
  assert.deepEqual(
    await fixture.runtime.manager.facts.list('calls'),
    before.calls,
  );
  assert.equal(fixture.requests.length, 5);
});

test('static structural hypotheses survive a retrieval worker that only knows the older techniques', async (t) => {
  const fixture = await setup(
    async (context, requests) => {
      const { entry, baselineRef } = await baseline(context);
      const proposed = await context.invoke('proposer', {
        action: 'propose',
        phase: 'static',
        entryCandidateRef: entry,
        baselineMeasurementRef: baselineRef,
        attempt: 1,
        goal: 'Explore a different decomposition',
        analysisRef: null,
        historyRef: null,
      });
      assert.equal(object(proposed).status, 'created');
      const analysis = object(requests.at(-1)?.input.analysis);
      const issues = analysis.issues as JsonObject[];
      const matches = analysis.matches as JsonObject[];
      assert.deepEqual(
        issues.map((issue) => issue.issue_type),
        ['loop_invariant_hoisting', 'work_decomposition', 'core_partition'],
      );
      assert.deepEqual(matches[0]?.issueIndexes, [2]);
      return {};
    },
    false,
    { structuralDiagnosis: true, initialValid: true },
  );
  t.after(() => fixture.dispose());
  const body = await readFile(fixture.retrievalScript, 'utf8');
  const document = await readFile(
    join(fixture.resourcesDirectory, 'knowledge/technique.json'),
  );
  const example = await readFile(
    join(fixture.resourcesDirectory, 'knowledge/example.txt'),
  );
  const match = {
    techniqueId: 'core_partition',
    score: 1,
    issueIndexes: [0],
    sourceReference: 'fixture/core-partition',
    documentDigest: createHash('sha256').update(document).digest('hex'),
    exampleDigest: createHash('sha256').update(example).digest('hex'),
  };
  await writeFile(
    fixture.retrievalScript,
    body
      .replace(
        'await writeFile(arg',
        "if(request.issues.length!==1 || request.issues[0].issue_type!=='core_partition') throw new Error('Unsupported static issue type');\nawait writeFile(arg",
      )
      .replace(
        "matches:[],knowledgeContext:''",
        `matches:${JSON.stringify([match])},knowledgeContext:'Fixture reference'`,
      ),
  );
  const result = await fixture.runtime.manager.run(fixture.recipePath, {
    id: 'structural-static-diagnosis',
  });
  assert.equal(result.status, 'succeeded', JSON.stringify(result.error));
});

test('valid empty static diagnosis skips retrieval and candidate generation', async (t) => {
  const fixture = await setup(async (context, requests) => {
    const { entry, baselineRef } = await baseline(context);
    const output = object(
      await context.invoke('proposer', {
        action: 'propose',
        phase: 'static',
        entryCandidateRef: entry,
        baselineMeasurementRef: baselineRef,
        attempt: 1,
        goal: 'Inspect',
        analysisRef: null,
        historyRef: null,
      }),
    );
    assert.equal(output.status, 'no-change');
    assert.equal(output.reasonCode, 'no-static-issues');
    assert.equal(output.candidateRef, entry);
    assert.equal(requests.length, 1);
    return output;
  }, true);
  t.after(() => fixture.dispose());
  const result = await fixture.runtime.manager.run(fixture.recipePath, {
    id: 'operator-empty',
  });
  assert.equal(result.status, 'succeeded');
  assert.equal(object(result.usage).evaluationRuns, 1);
});

test('operator summary model failure preserves completed effects and retries the unfinished summary', async (t) => {
  const fixture = await setup(
    async (context) => {
      const { entry, baselineRef } = await baseline(context);
      const proposed = object(
        await context.invoke('proposer', {
          action: 'propose',
          phase: 'static',
          entryCandidateRef: entry,
          baselineMeasurementRef: baselineRef,
          attempt: 1,
          goal: 'Optimize',
          analysisRef: null,
          historyRef: null,
        }),
      );
      const evaluated = object(
        await context.invoke('evaluator', {
          action: 'evaluate',
          candidateRef: proposed.candidateRef,
          caseIds: ['fixed'],
        }),
      );
      const decision = object(
        await context.invoke('selector', {
          incumbentMeasurementRef: baselineRef,
          candidateMeasurementRef: evaluated.measurementRef,
        }),
      );
      return object(
        await context.invoke('summarizer', {
          action: 'summarize',
          actions: [proposed],
          phase: 'static',
          entryCandidateRef: entry,
          analysisRef: proposed.analysisRef,
          historyRef: null,
          attempt: 1,
          candidateRefs: [proposed.candidateRef],
          measurementRefs: [evaluated.measurementRef],
          decisionRef: decision.decisionRef,
          outcome: 'adopted',
        }),
      );
    },
    false,
    { failSummary: true, initialValid: true },
  );
  t.after(() => fixture.dispose());
  await assert.rejects(
    fixture.runtime.manager.run(fixture.recipePath, {
      id: 'operator-summary-failed',
    }),
    /summary model failed/,
  );
  const before = {
    calls: await fixture.runtime.manager.facts.list('calls'),
    measurements: await fixture.runtime.manager.facts.list('measurements'),
    requests: fixture.requests.length,
  };
  assert.equal(before.measurements.length, 2);
  await assert.rejects(
    fixture.runtime.manager.run(fixture.recipePath, {
      id: 'operator-summary-failed',
      resume: true,
    }),
    /summary model failed/,
  );
  assert.equal(fixture.requests.length, before.requests + 1);
  assert.deepEqual(
    await fixture.runtime.manager.facts.list('measurements'),
    before.measurements,
  );
  for (const call of before.calls.filter((call) => call.status === 'succeeded'))
    assert.deepEqual(
      await fixture.runtime.manager.facts.read('calls', string(call.callId)),
      call,
    );
});

test('metric Proposer executes two rounds with measured diagnostics, current best parents and delivered hardware/history', async (t) => {
  const hardwareText =
    '# User hardware\r\nOnly these provided facts are allowed.  \r\n';
  const fixture = await setup(
    async (context, requests) => {
      const { entry, baselineRef } = await baseline(context);
      let parent = entry,
        incumbent = baselineRef,
        historyRef = null;
      let diagnostic = string(
        object(
          await context.invoke('evaluator', {
            action: 'profile',
            candidateRef: parent,
            caseIds: ['fixed'],
            assessmentMeasurementRef: incumbent,
          }),
        ).measurementRef,
      );
      for (let round = 1; round <= 2; round++) {
        const proposed = object(
          await context.invoke('proposer', {
            action: 'propose',
            phase: 'metrics',
            parentCandidateRef: parent,
            incumbentMeasurementRef: incumbent,
            diagnosticMeasurementRef: diagnostic,
            round,
            historyRef,
            staticHistoryRef: null,
            goal: 'Optimize measured activity',
          }),
        );
        assert.equal(proposed.status, 'created');
        const assessed = object(
          await context.invoke('evaluator', {
            action: 'evaluate',
            candidateRef: proposed.candidateRef,
            caseIds: ['fixed'],
          }),
        );
        const selected = object(
          await context.invoke('selector', {
            incumbentMeasurementRef: incumbent,
            candidateMeasurementRef: assessed.measurementRef,
          }),
        );
        assert.equal(selected.accepted, true);
        const nextProfile = object(
          await context.invoke('evaluator', {
            action: 'profile',
            candidateRef: proposed.candidateRef,
            caseIds: ['fixed'],
            assessmentMeasurementRef: assessed.measurementRef,
          }),
        );
        const summarized = object(
          await context.invoke('summarizer', {
            action: 'summarize',
            actions: [proposed],
            phase: 'metrics',
            parentCandidateRef: parent,
            incumbentMeasurementRef: incumbent,
            analysisRef: proposed.analysisRef,
            round,
            historyRef,
            candidateRefs: [proposed.candidateRef],
            measurementRefs: [assessed.measurementRef],
            decisionRef: selected.decisionRef,
            candidateDiagnosticMeasurementRef: nextProfile.measurementRef,
            outcome: 'adopted',
          }),
        );
        historyRef = string(summarized.historyRef);
        parent = string(proposed.candidateRef);
        incumbent = string(assessed.measurementRef);
        diagnostic = string(nextProfile.measurementRef);
      }
      const generates = requests.filter(
        (request) => object(request.input).stage === 'generate',
      );
      const analyses = requests.filter(
        (request) => object(request.input).stage === 'diagnose-metrics',
      );
      const summaries = requests.filter(
        (request) => request.input.stage === 'summarize',
      );
      assert.equal(summaries.length, 2);
      for (const { input } of summaries) {
        assert.equal(input.history, undefined);
        assert.equal(input.staticHistory, undefined);
      }
      assert.equal(generates.length, 2);
      assert.equal(analyses.length, 2);
      for (const { input } of analyses) {
        const example = object(object(input.evidenceGuide).example);
        assert.equal(typeof example.value, 'number');
        assert.match(string(example.path), /^\/kernels\/0\/metrics\//);
      }
      assert.equal(object(generates[0]!.input).hardwareContext, hardwareText);
      assert.equal(object(generates[1]!.input).hardwareContext, hardwareText);
      assert.equal(object(analyses[0]!.input).hardwareContext, hardwareText);
      assert.deepEqual(object(generates[0]!.input).history, []);
      assert.match(
        JSON.stringify(object(generates[1]!.input).history),
        /candidateMs.*9/,
      );
      const history = generates[1]!.input.history;
      assert.ok(Array.isArray(history));
      assert.deepEqual(object(history[0]).lessons, [
        { text: 'Use one hypothesis', basis: 'evaluation' },
      ]);
      assert.equal(
        generates[1]!.source,
        operatorFixtureSource('fixture:latency=9'),
      );
      return { parent, historyRef };
    },
    false,
    {
      metrics: true,
      initialValid: true,
      hardwareText,
      summaryBasis: 'evaluation',
    },
  );
  t.after(() => fixture.dispose());
  const result = await fixture.runtime.manager.run(fixture.recipePath, {
    id: 'metrics-two-rounds',
  });
  assert.equal(result.status, 'succeeded');
});

test('metric repairs use the failed candidate and deliver the complete user hardware document', async (t) => {
  const hardwareText = '# Hardware\nUser-provided capacity context.\n';
  const fixture = await setup(
    async (context, requests) => {
      const { entry, baselineRef } = await baseline(context);
      const diagnostic = object(
        await context.invoke('evaluator', {
          action: 'profile',
          candidateRef: entry,
          caseIds: ['fixed'],
          assessmentMeasurementRef: baselineRef,
        }),
      );
      const proposed = object(
        await context.invoke('proposer', {
          action: 'propose',
          phase: 'metrics',
          parentCandidateRef: entry,
          incumbentMeasurementRef: baselineRef,
          diagnosticMeasurementRef: diagnostic.measurementRef,
          round: 1,
          historyRef: null,
          staticHistoryRef: null,
          goal: 'Optimize the measured bottleneck',
        }),
      );
      const failed = object(
        await context.invoke('evaluator', {
          action: 'evaluate',
          candidateRef: proposed.candidateRef,
          caseIds: ['fixed'],
        }),
      );
      const repaired = object(
        await context.invoke('proposer', {
          action: 'repair',
          phase: 'metrics',
          failedCandidateRef: proposed.candidateRef,
          measurementRef: failed.measurementRef,
          analysisRef: proposed.analysisRef,
          round: 1,
          repairIndex: 1,
          historyRef: null,
          staticHistoryRef: null,
          goal: 'Repair the numerical defect',
        }),
      );
      assert.equal(repaired.status, 'created');
      const repairRequest = requests.find(
        (request) => object(request.input).stage === 'repair',
      );
      assert.ok(repairRequest);
      assert.equal(
        repairRequest.source,
        operatorFixtureSource('fixture:incorrect'),
      );
      assert.equal(object(repairRequest.input).hardwareContext, hardwareText);
      const assessed = object(
        await context.invoke('evaluator', {
          action: 'evaluate',
          candidateRef: repaired.candidateRef,
          caseIds: ['fixed'],
        }),
      );
      const selection = object(
        await context.invoke('selector', {
          incumbentMeasurementRef: baselineRef,
          candidateMeasurementRef: assessed.measurementRef,
        }),
      );
      const rejectedProfile = object(
        await context.invoke('evaluator', {
          action: 'profile',
          candidateRef: repaired.candidateRef,
          caseIds: ['fixed'],
          assessmentMeasurementRef: assessed.measurementRef,
        }),
      );
      const summary = object(
        await context.invoke('summarizer', {
          action: 'summarize',
          actions: [proposed, repaired],
          phase: 'metrics',
          parentCandidateRef: entry,
          incumbentMeasurementRef: baselineRef,
          analysisRef: proposed.analysisRef,
          round: 1,
          historyRef: null,
          candidateRefs: [proposed.candidateRef, repaired.candidateRef],
          measurementRefs: [failed.measurementRef, assessed.measurementRef],
          decisionRef: selection.decisionRef,
          candidateDiagnosticMeasurementRef: rejectedProfile.measurementRef,
          outcome: 'verified-no-gain',
        }),
      );
      const summaryRequest = requests.find(
        (request) => object(request.input).stage === 'summarize',
      );
      assert.ok(summaryRequest);
      assert.match(
        JSON.stringify(object(summaryRequest.input).actions),
        /Changed fixture:latency=12/,
      );
      assert.match(
        JSON.stringify(object(summaryRequest.input).evidence),
        /KERNEL_CONTRACT_FAILED/,
      );
      await context.invoke('proposer', {
        action: 'propose',
        phase: 'metrics',
        parentCandidateRef: entry,
        incumbentMeasurementRef: baselineRef,
        diagnosticMeasurementRef: diagnostic.measurementRef,
        round: 2,
        historyRef: summary.historyRef,
        staticHistoryRef: null,
        goal: 'Use measured candidate feedback',
      });
      const next = requests
        .filter(({ input }) => input.stage === 'diagnose-metrics')
        .at(-1);
      assert.ok(next && Array.isArray(next.input.history));
      const record = object(next.input.history[0]);
      assert.equal(object(record.facts).selectedCandidateRef, entry);
      const incumbent = await context.readMeasurement(baselineRef);
      assert.deepEqual(record.experience, {
        condition: {
          comparisonKey: incumbent.comparisonKey,
          parentCandidateRef: entry,
          incumbentMeasurementRef: baselineRef,
          diagnosticMeasurementRef: diagnostic.measurementRef,
        },
        action: {
          basis: 'agent-report',
          description: `propose: created; ${proposed.rationale}\nrepair: created; ${repaired.rationale}`,
          candidateRefs: [proposed.candidateRef, repaired.candidateRef],
        },
        result: {
          outcome: 'verified-no-gain',
          wasTransformCorrect: true,
          accepted: false,
          baselineMs: 10,
          candidateMs: 12,
          improvement: -0.2,
          selectedCandidateRef: entry,
        },
        evidence: {
          measurementRefs: [failed.measurementRef, assessed.measurementRef],
          decisionRef: selection.decisionRef,
        },
      });
      assert.equal(
        record.candidateDiagnosticMeasurementRef,
        rejectedProfile.measurementRef,
      );
      const feedback = object(record.candidateProfileFeedback);
      assert.equal(feedback.status, 'completed');
      assert.match(JSON.stringify(feedback), /aiv_vec_ratio/);
      const savedHistory = object(
        await context.artifacts.readJson(string(summary.historyRef)),
      );
      const stored = object(
        await context.artifacts.readJson(string(summary.summaryRef)),
      );
      const { experience, ...legacySummary } = stored;
      const historyWith = async (replacement: JsonObject) =>
        context.artifacts.putJson({
          ...savedHistory,
          summaryRefs: [await context.artifacts.putJson(replacement)],
        });
      const alteredResult = { ...object(stored.facts), accepted: true };
      const alteredExperience = {
        ...object(experience),
        result: alteredResult,
      };
      const tampered = await historyWith({
        ...stored,
        experience: alteredExperience,
      });
      await assert.rejects(
        priorHistory(tampered, 2, entry, context),
        /experience differs from verified facts/,
      );
      const tamperedFacts = await historyWith({
        ...stored,
        experience: alteredExperience,
        facts: alteredResult,
      });
      await assert.rejects(
        priorHistory(tamperedFacts, 2, entry, context),
        /history facts mismatch/,
      );
      const legacy = await priorHistory(
        await historyWith(legacySummary),
        2,
        entry,
        context,
      );
      assert.deepEqual(legacy.summaries, [legacySummary]);
      return summary;
    },
    false,
    { metrics: true, hardwareText },
  );
  t.after(() => fixture.dispose());
  assert.equal(
    (
      await fixture.runtime.manager.run(fixture.recipePath, {
        id: 'metric-repair',
      })
    ).status,
    'succeeded',
  );
});

test('invalid metric analysis rereads fact history through twelve rounds beyond former ceilings', async (t) => {
  const fixture = await setup(
    async (context, requests) => {
      const { entry, baselineRef } = await baseline(context);
      const diagnostic = object(
        await context.invoke('evaluator', {
          action: 'profile',
          candidateRef: entry,
          caseIds: ['fixed'],
          assessmentMeasurementRef: baselineRef,
        }),
      );
      let historyRef = null;
      for (let round = 1; round <= 12; round++) {
        const result = object(
          await context.invoke('proposer', {
            action: 'propose',
            phase: 'metrics',
            parentCandidateRef: entry,
            incumbentMeasurementRef: baselineRef,
            diagnosticMeasurementRef: diagnostic.measurementRef,
            round,
            historyRef,
            staticHistoryRef: null,
            goal: 'Analyze the measured profile',
          }),
        );
        assert.equal(result.status, 'failed');
        assert.equal(result.candidateRef, entry);
        assert.equal(
          object(await context.artifacts.readJson(string(result.errorRef)))
            .phase,
          'metrics',
        );
        const summary = object(
          await context.invoke('summarizer', {
            action: 'summarize',
            actions: [result],
            phase: 'metrics',
            parentCandidateRef: entry,
            incumbentMeasurementRef: baselineRef,
            analysisRef: result.analysisRef,
            round,
            historyRef,
            candidateRefs: [],
            measurementRefs: [],
            decisionRef: null,
            candidateDiagnosticMeasurementRef: null,
            outcome: 'proposal-failed',
          }),
        );
        historyRef = string(summary.historyRef);
      }
      assert.equal(
        requests.some((request) => object(request.input).stage === 'generate'),
        false,
      );
      assert.equal(
        requests.filter(
          (request) => object(request.input).stage === 'diagnose-metrics',
        ).length,
        12 * 4,
      );
      for (const request of requests.filter(
        (r) => object(r.input).stage === 'diagnose-metrics',
      ))
        assert.deepEqual(object(request.input).history, []);
      const history = object(await context.artifacts.readJson(historyRef!));
      assert.equal((history.summaryRefs as string[]).length, 12);
      return { historyRef };
    },
    false,
    { metrics: true, invalidMetrics: true, historyWindow: 0 },
  );
  t.after(() => fixture.dispose());
  assert.equal(
    (
      await fixture.runtime.manager.run(fixture.recipePath, {
        id: 'metric-analysis-failure',
      })
    ).status,
    'succeeded',
  );
});

test('operator source bytes follow the explicit Application Target rather than a proposer ceiling', async (t) => {
  const outputSource =
    operatorFixtureSource('fixture:latency=8') + `# ${'€'.repeat(12000)}\n`;
  for (const permitted of [true, false]) {
    const fixture = await setup(
      async (context) => {
        const { entry, baselineRef } = await baseline(context);
        return object(
          await context.invoke('proposer', {
            action: 'propose',
            phase: 'static',
            entryCandidateRef: entry,
            baselineMeasurementRef: baselineRef,
            attempt: 1,
            goal: 'Apply the complete authorized source',
            analysisRef: null,
            historyRef: null,
          }),
        );
      },
      false,
      { initialValid: true, outputSource },
    );
    t.after(() => fixture.dispose());
    if (permitted) {
      const targetPath = join(fixture.root, 'example/target.yaml');
      const target = object(parse(await readFile(targetPath, 'utf8')));
      object(object((target.entries as JsonObject[])[0]).content).maxBytes =
        65536;
      object(target.constraints).maxChangedBytes = 65536;
      await writeFile(targetPath, stringify(target));
      const result = await fixture.runtime.manager.run(fixture.recipePath, {
        id: 'large-source-permitted',
      });
      assert.equal(object(result.output).status, 'created');
      const candidate = await fixture.runtime.manager.facts.read(
        'candidates',
        string(object(result.output).candidateRef),
      );
      const tree = object(
        await fixture.runtime.manager
          .artifactsFor('large-source-permitted')
          .readJson(string(candidate.artifactRef)),
      );
      assert.equal(
        Buffer.from(
          string(object((tree.files as JsonObject[])[0]).base64),
          'base64',
        ).toString('utf8'),
        outputSource,
      );
    } else {
      const result = await fixture.runtime.manager.run(fixture.recipePath, {
        id: 'large-source-rejected',
      });
      assert.equal(result.status, 'succeeded');
      const output = object(result.output);
      assert.equal(output.status, 'failed');
      assert.equal(output.reasonCode, 'invalid-model-output');
      assert.equal(output.diffRef, null);
      const error = object(
        await fixture.runtime.manager
          .artifactsFor('large-source-rejected')
          .readJson(string(output.errorRef)),
      );
      assert.match(string(error.message), /content size outside bounds/);
      assert.equal(
        (await fixture.runtime.manager.facts.list('candidates')).length,
        1,
      );
    }
  }
});

test('a missing static summary explanation fails after supplemental rounds', async (t) => {
  const fixture = await setup(
    async (context) => {
      const { entry, baselineRef } = await baseline(context);
      const proposal = object(
        await context.invoke('proposer', {
          action: 'propose',
          phase: 'static',
          entryCandidateRef: entry,
          baselineMeasurementRef: baselineRef,
          attempt: 1,
          goal: 'One supported change',
          analysisRef: null,
          historyRef: null,
        }),
      );
      await assert.rejects(
        context.invoke('summarizer', {
          action: 'summarize',
          actions: [proposal],
          phase: 'static',
          entryCandidateRef: entry,
          analysisRef: proposal.analysisRef,
          historyRef: null,
          attempt: 1,
          candidateRefs: [entry],
          measurementRefs: [],
          decisionRef: null,
          outcome: 'no-change',
        }),
        /summary|final reply/i,
      );
      return {};
    },
    false,
    { noChange: true, invalidSummary: true },
  );
  t.after(() => fixture.dispose());
  assert.equal(
    (
      await fixture.runtime.manager.run(fixture.recipePath, {
        id: 'invalid-static-summary',
      })
    ).status,
    'succeeded',
  );
  assert.equal(
    fixture.requests.filter(({ input }) => input.stage === 'summarize').length,
    4,
  );
  const summaryCall = (await fixture.runtime.manager.facts.list('calls')).find(
    (call) => call.bindingId === 'summarizer',
  );
  assert.equal(summaryCall?.status, 'failed');
  assert.equal(summaryCall?.output, undefined);
});

for (const abortAt of ['summary', 'history'] as const)
  test(`cancelling while writing ${abortAt} artifacts keeps the summary call cancelled`, async (t) => {
    const controller = new AbortController();
    const writes: string[] = [];
    const fixture = await setup(
      async (context) => {
        const { entry, baselineRef } = await baseline(context);
        const proposal = object(
          await context.invoke('proposer', {
            action: 'propose',
            phase: 'static',
            entryCandidateRef: entry,
            baselineMeasurementRef: baselineRef,
            attempt: 1,
            goal: 'Keep the unchanged candidate',
            analysisRef: null,
            historyRef: null,
          }),
        );
        const artifacts = context.artifacts;
        const putJson = artifacts.putJson;
        artifacts.putJson = async (value) => {
          const ref = await putJson.call(artifacts, value);
          const version = object(value).schemaVersion;
          const kind =
            version === 'rsi.operator-summary/v1'
              ? 'summary'
              : version === 'rsi.operator-history/v1'
                ? 'history'
                : null;
          if (kind !== null) writes.push(kind);
          if (kind === abortAt)
            controller.abort(new Error('Cancelled during summary persistence'));
          return ref;
        };
        try {
          return object(
            await context.invoke('summarizer', {
              action: 'summarize',
              actions: [proposal],
              phase: 'static',
              entryCandidateRef: entry,
              analysisRef: proposal.analysisRef,
              historyRef: null,
              attempt: 1,
              candidateRefs: [entry],
              measurementRefs: [],
              decisionRef: null,
              outcome: 'no-change',
            }),
          );
        } finally {
          artifacts.putJson = putJson;
        }
      },
      false,
      { noChange: true },
    );
    t.after(() => fixture.dispose());
    await assert.rejects(
      fixture.runtime.manager.run(fixture.recipePath, {
        id: `cancel-${abortAt}-persistence`,
        signal: controller.signal,
      }),
      /Cancelled during summary persistence/,
    );
    const calls = await fixture.runtime.manager.facts.list('calls');
    const summarized = calls.filter(
      (call) =>
        call.pluginId === 'summarizer.operator' &&
        object(call.input).action === 'summarize',
    );
    assert.equal(summarized.length, 1);
    assert.equal(summarized[0]!.status, 'cancelled');
    assert.deepEqual(
      writes,
      abortAt === 'summary' ? ['summary'] : ['summary', 'history'],
    );
  });

test('asynchronous invalid generation retains error evidence and history for the next static attempt', async (t) => {
  const fixture = await setup(
    async (context, requests) => {
      const { entry, baselineRef } = await baseline(context);
      const first = object(
        await context.invoke('proposer', {
          action: 'propose',
          phase: 'static',
          entryCandidateRef: entry,
          baselineMeasurementRef: baselineRef,
          attempt: 1,
          goal: 'Optimize',
          analysisRef: null,
          historyRef: null,
        }),
      );
      assert.equal(first.status, 'failed');
      assert.equal(first.reasonCode, 'invalid-model-output');
      assert.equal(first.candidateRef, entry);
      assert.equal(first.diffRef, null);
      const error = object(
        await context.artifacts.readJson(string(first.errorRef)),
      );
      assert.equal(error.stage, 'propose');
      assert.equal(error.phase, 'static');
      assert.equal(error.attempt, 1);
      assert.match(
        string(error.message),
        /change is not authorized: create input\.py/,
      );
      const summary = object(
        await context.invoke('summarizer', {
          action: 'summarize',
          actions: [first],
          phase: 'static',
          entryCandidateRef: entry,
          analysisRef: first.analysisRef,
          historyRef: null,
          attempt: 1,
          candidateRefs: [entry],
          measurementRefs: [],
          decisionRef: null,
          outcome: 'proposal-failed',
        }),
      );
      const history = await readHistory(string(summary.historyRef), context);
      assert.equal(history.summaries[0]!.facts.outcome, 'proposal-failed');
      assert.equal(history.summaries[0]!.facts.wasTransformCorrect, null);
      const next = object(
        await context.invoke('proposer', {
          action: 'propose',
          phase: 'static',
          entryCandidateRef: entry,
          baselineMeasurementRef: baselineRef,
          attempt: 2,
          goal: 'Optimize differently',
          analysisRef: first.analysisRef,
          historyRef: summary.historyRef,
        }),
      );
      assert.equal(next.status, 'failed');
      assert.equal(
        object(await context.artifacts.readJson(string(next.errorRef))).attempt,
        2,
      );
      assert.deepEqual(
        requests.map((request) => object(request.input).stage),
        [
          'diagnose',
          ...Array(4).fill('generate'),
          'summarize',
          ...Array(4).fill('generate'),
        ],
      );
      assert.match(
        JSON.stringify(object(requests.at(-1)!.input).history),
        /proposal-failed/,
      );
      return next;
    },
    false,
    { invalidEdits: 'generate', sourcePath: 'kernels/transpose.py' },
  );
  t.after(() => fixture.dispose());
  assert.equal(
    (
      await fixture.runtime.manager.run(fixture.recipePath, {
        id: 'async-invalid-generation',
      })
    ).status,
    'succeeded',
  );
});

test('asynchronous invalid repair retains the failed source and repair error without losing the measured history', async (t) => {
  const fixture = await setup(
    async (context, requests) => {
      const { entry, baselineRef } = await baseline(context);
      const first = object(
        await context.invoke('proposer', {
          action: 'propose',
          phase: 'static',
          entryCandidateRef: entry,
          baselineMeasurementRef: baselineRef,
          attempt: 1,
          goal: 'Optimize',
          analysisRef: null,
          historyRef: null,
        }),
      );
      const measured = object(
        await context.invoke('evaluator', {
          action: 'evaluate',
          candidateRef: first.candidateRef,
          caseIds: ['fixed'],
        }),
      );
      const repair = object(
        await context.invoke('proposer', {
          action: 'repair',
          phase: 'static',
          failedCandidateRef: first.candidateRef,
          measurementRef: measured.measurementRef,
          analysisRef: first.analysisRef,
          historyRef: null,
          attempt: 1,
          repairIndex: 1,
          goal: 'Repair',
        }),
      );
      assert.equal(
        requests.filter(({ input }) => input.stage === 'repair').length,
        4,
      );
      assert.equal(repair.status, 'failed');
      assert.equal(repair.reasonCode, 'invalid-model-output');
      assert.equal(repair.candidateRef, first.candidateRef);
      assert.equal(repair.analysisRef, first.analysisRef);
      const error = object(
        await context.artifacts.readJson(string(repair.errorRef)),
      );
      assert.equal(error.stage, 'repair');
      assert.equal(error.phase, 'static');
      const summary = object(
        await context.invoke('summarizer', {
          action: 'summarize',
          actions: [first, repair],
          phase: 'static',
          entryCandidateRef: entry,
          analysisRef: first.analysisRef,
          historyRef: null,
          attempt: 1,
          candidateRefs: [first.candidateRef],
          measurementRefs: [measured.measurementRef],
          decisionRef: null,
          outcome: 'verification-failed',
        }),
      );
      const history = await readHistory(string(summary.historyRef), context);
      assert.equal(history.summaries[0]!.facts.wasTransformCorrect, false);
      return summary;
    },
    false,
    { invalidEdits: 'repair', sourcePath: 'kernels/transpose.py' },
  );
  t.after(() => fixture.dispose());
  assert.equal(
    (
      await fixture.runtime.manager.run(fixture.recipePath, {
        id: 'async-invalid-repair',
      })
    ).status,
    'succeeded',
  );
});

for (const [label, error] of [
  ['infrastructure', new Error('Fixture model transport failed')],
  [
    'unknown',
    Object.assign(new AgentOutputError('Fixture model outcome unconfirmed'), {
      status: 'unknown',
    }),
  ],
  ['abort', new DOMException('Fixture model request cancelled', 'AbortError')],
] as const) {
  test(`asynchronous generation ${label} failure remains fatal`, async (t) => {
    const fixture = await setup(
      async (context) => {
        const { entry, baselineRef } = await baseline(context);
        return object(
          await context.invoke('proposer', {
            action: 'propose',
            phase: 'static',
            entryCandidateRef: entry,
            baselineMeasurementRef: baselineRef,
            attempt: 1,
            goal: 'Optimize',
            analysisRef: null,
            historyRef: null,
          }),
        );
      },
      false,
      { editRejection: { stage: 'generate', error } },
    );
    t.after(() => fixture.dispose());
    await assert.rejects(
      fixture.runtime.manager.run(fixture.recipePath, {
        id: `async-fatal-${label}`,
      }),
      (failure: unknown) =>
        failure instanceof Error && failure.message.includes(error.message),
    );
  });
}

for (const repair of [false, true]) {
  test(
    repair
      ? 'metric repair rejects an absent hypothesis'
      : 'metric diagnosis can finish without retrieval, generation or candidate commit',
    async (t) => {
      const fixture = await setup(
        async (context, requests) => {
          const { entry, baselineRef } = await baseline(context);
          const diagnostic = object(
            await context.invoke('evaluator', {
              action: 'profile',
              candidateRef: entry,
              caseIds: ['fixed'],
              assessmentMeasurementRef: baselineRef,
            }),
          );
          const proposal = object(
            await context.invoke('proposer', {
              action: 'propose',
              phase: 'metrics',
              parentCandidateRef: entry,
              incumbentMeasurementRef: baselineRef,
              diagnosticMeasurementRef: diagnostic.measurementRef,
              round: 1,
              historyRef: null,
              staticHistoryRef: null,
              goal: 'Find a distinct testable hypothesis',
            }),
          );
          assert.equal(proposal.status, 'no-change');
          assert.equal(proposal.reasonCode, 'no-new-hypothesis');
          assert.equal(proposal.candidateRef, entry);
          assert.equal(
            proposal.rationale,
            'No distinct testable transformation remains',
          );
          assert.deepEqual(
            requests.map(({ input }) => input.stage),
            ['diagnose-metrics'],
          );
          const analysis = object(
            await context.artifacts.readJson(string(proposal.analysisRef)),
          );
          assert.equal(analysis.retrievalStatus, 'skipped');
          assert.equal(analysis.retrievalRef, null);
          assert.deepEqual(analysis.diagnosis, {
            status: 'no-new-hypothesis',
            reason: 'No distinct testable transformation remains',
          });
          const summary = object(
            await context.invoke('summarizer', {
              action: 'summarize',
              phase: 'metrics',
              parentCandidateRef: entry,
              incumbentMeasurementRef: baselineRef,
              round: 1,
              analysisRef: proposal.analysisRef,
              historyRef: null,
              actions: [proposal],
              candidateRefs: [entry],
              measurementRefs: [],
              decisionRef: null,
              candidateDiagnosticMeasurementRef: null,
              outcome: 'no-change',
            }),
          );
          const stored = object(
            await context.artifacts.readJson(string(summary.summaryRef)),
          );
          assert.equal(object(stored.facts).candidateMs, null);
          assert.equal(object(stored.facts).accepted, false);
          assert.deepEqual(object(stored.experience).result, stored.facts);
          assert.deepEqual(object(stored.experience).evidence, {
            measurementRefs: [],
            decisionRef: null,
          });
          const history = await priorHistory(
            string(summary.historyRef),
            2,
            entry,
            context,
          );
          assert.equal(history.summaries[0]!.facts.outcome, 'no-change');
          if (repair)
            await context.invoke('proposer', {
              action: 'repair',
              phase: 'metrics',
              failedCandidateRef: entry,
              measurementRef: baselineRef,
              analysisRef: proposal.analysisRef,
              round: 1,
              repairIndex: 1,
              historyRef: null,
              staticHistoryRef: null,
              goal: 'Do not repair an absent hypothesis',
            });
          return proposal;
        },
        false,
        { metrics: true, noMetricsHypothesis: true },
      );
      t.after(() => fixture.dispose());
      const run = () =>
        fixture.runtime.manager.run(fixture.recipePath, {
          id: 'no-metric-hypothesis',
        });
      if (repair)
        await assert.rejects(
          run,
          /Metric repair requires a completed analysis/,
        );
      else assert.equal((await run()).status, 'succeeded');
    },
  );
}

for (const basis of ['evaluation', 'agent-report', 'hypothesis'] as const) {
  test(`unmeasured summary ${basis} claims retain their actual evidence strength`, async (t) => {
    const fixture = await setup(
      async (context) => {
        const { entry, baselineRef } = await baseline(context);
        const proposal = object(
          await context.invoke('proposer', {
            action: 'propose',
            phase: 'static',
            entryCandidateRef: entry,
            baselineMeasurementRef: baselineRef,
            attempt: 1,
            goal: 'Find a testable change',
            analysisRef: null,
            historyRef: null,
          }),
        );
        const summary = object(
          await context.invoke('summarizer', {
            action: 'summarize',
            phase: 'static',
            entryCandidateRef: entry,
            attempt: 1,
            analysisRef: proposal.analysisRef,
            historyRef: null,
            actions: [proposal],
            candidateRefs: [entry],
            measurementRefs: [],
            decisionRef: null,
            outcome: 'no-change',
          }),
        );
        const stored = object(
          await context.artifacts.readJson(string(summary.summaryRef)),
        );
        assert.equal(stored.summaryStatus, 'available');
        assert.equal(
          stored.explanation,
          'Observed attempt facts; cause remains a hypothesis',
        );
        if (basis !== 'evaluation')
          assert.deepEqual(stored.lessons, [
            { text: 'Use one hypothesis', basis },
          ]);
        else assert.deepEqual(stored.lessons, []);
        return summary;
      },
      true,
      { summaryBasis: basis },
    );
    t.after(() => fixture.dispose());
    const result = await fixture.runtime.manager.run(fixture.recipePath, {
      id: `summary-basis-${basis}`,
    });
    assert.equal(result.status, 'succeeded');
  });
}
