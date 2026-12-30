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

import { FileWorkspaces } from '../../src/runtime/storage/index.js';
import assert from 'node:assert/strict';
import { piDefinition } from '../../src/plugins/agent-pi/index.js';
import { registerMemory, reviewMeasurements } from '../helpers/memory-agent.js';
import { reflectionDefinition } from '../../src/plugins/reflection-agent/index.js';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve, join, matchesGlob } from 'node:path';
import { stringify } from 'yaml';
import type {
  AgentInput,
  AgentbenchInput,
  AgentbenchOutput,
  ApplicationInput,
  ApplicationOutput,
  RuntimeContext,
  JsonObject,
  OperationDefinition,
} from '../../src/contracts/index.js';
import {
  applicationContract,
  agentContract,
  agentbenchContract,
  parseFileTree,
  memoryContract,
  reflectionContract,
} from '../../src/contracts/index.js';
import {
  evaluationFeedbackSchema,
  typedArtifact,
} from '../../src/contracts/models/measurement.js';
import { object, string } from '../../src/shared/json.js';
import { Manager } from '../../src/runtime/manager/index.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { readPolicyDocument } from '../../src/runtime/compiler/document.js';
import { paretoEvolutionProposerDefinition } from '../../src/plugins/proposer-pareto-evolution/index.js';
import { proposerDefinition } from '../../src/plugins/proposer-agent/index.js';
import {
  checkTarget,
  parseTarget,
} from '../../src/plugins/shared/file-application/target.js';

interface EvaluationCall {
  candidateRef: string;
  taskIds: string[];
  files: Record<string, string>;
}

interface AgentCall {
  moduleId: string;
  request: AgentInput;
  metadata: JsonObject;
  evidence: JsonObject;
  projectFiles: Record<string, string>;
  candidateFiles: Record<string, string>;
}

function fileTree(files: Record<string, string>): JsonObject {
  return {
    kind: 'file-tree',
    files: Object.entries(files)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, content]) => ({
        path,
        mode: process.platform === 'win32' ? 0o666 : 0o644,
        base64: Buffer.from(content, 'utf8').toString('base64'),
      })),
  };
}

export function decodeTree(value: JsonObject): Record<string, string> {
  return Object.fromEntries(
    parseFileTree(value).files.map((file) => [
      file.path,
      Buffer.from(file.base64, 'base64').toString('utf8'),
    ]),
  );
}

async function createGepaApplication(
  config: JsonObject,
  services: RuntimeContext,
) {
  const baseline = object(config.files ?? {});
  const rawTarget: JsonObject = {
    schemaVersion: 'rsi.target/v1',
    id: 'gepa-modules',
    entries: Object.keys(baseline).map((path) => ({
      path,
      kind: 'file',
      description: `GEPA module ${path}`,
      changes: ['modify'],
      content: { encoding: 'utf-8', minBytes: 1 },
    })),
  };
  const target = parseTarget(rawTarget);
  const readTree = async (ref: string) =>
    Object.fromEntries(
      parseFileTree(await services.artifacts.readJson(ref)).files.map(
        ({ path, mode, base64 }) => [path, { mode, content: base64 }],
      ),
    );
  return {
    baseline,
    rawTarget,
    async changes(before: string, after: string, constraints?: JsonObject) {
      return checkTarget(
        await readTree(before),
        await readTree(after),
        target,
        constraints,
      );
    },
  };
}

const fakeApplication: OperationDefinition<
  ApplicationInput,
  ApplicationOutput
> = {
  id: 'test.gepa-application',
  configSchema: { type: 'object' },
  contract: applicationContract,
  async create(config, services) {
    const state = await createGepaApplication(config, services);
    const { baseline, rawTarget } = state;
    return {
      async execute(input, context) {
        if (input.action === 'initialize') {
          const artifactRef = await context.artifacts.putJson(
            fileTree(
              Object.fromEntries(
                Object.entries(baseline).map(([path, value]) => [
                  path,
                  string(value),
                ]),
              ),
            ),
          );
          return {
            action: 'initialize',
            initialCandidateRef: await context.recordCandidate(
              artifactRef,
              null,
            ),
            target: rawTarget,
            capabilities: [],
          };
        }
        if (input.action === 'validate') {
          const parent = await context.readCandidate(input.parentCandidateRef);
          await state.changes(
            parent.artifactRef,
            input.artifactRef,
            input.editConstraints,
          );
          return { action: 'validate' };
        }
        if (input.action === 'commit') {
          const parent = await context.readCandidate(input.parentCandidateRef);
          const artifactRef = await context.artifacts.capture(
            (await context.workspaces.read(input.editRef)).directory,
          );
          const changes = await state.changes(
            parent.artifactRef,
            artifactRef,
            input.editConstraints,
          );
          if (!changes.length)
            return {
              action: 'commit',
              status: 'no-change',
              candidateRef: parent.ref,
              diffRef: null,
            };
          return {
            action: 'commit',
            status: 'created',
            candidateRef: await context.recordCandidate(
              artifactRef,
              parent.ref,
            ),
            diffRef: await context.artifacts.putJson({ changed: true }),
          };
        }
        if (input.action === 'acquire') {
          return {
            action: 'acquire',
            instanceId: input.instanceId,
            execution: {},
          };
        }
        if (input.action === 'release') {
          return {
            action: 'release',
            instanceId: input.instanceId,
            status: 'released',
          };
        }
        throw Error('Unexpected Application action');
      },
      async dispose() {},
    };
  },
};

interface ScoreEntry {
  scores: Record<string, number | null>;
  error?: string;
  status?: 'succeeded' | 'failed' | 'cancelled' | 'unknown';
  comparisonKey?: string | null;
  itemComparisonKey?: string | null;
  metricMapping?: string;
  byTaskSet?: Record<string, ScoreEntry>;
  statuses?: Record<string, 'succeeded' | 'failed' | 'unknown'>;
  marker?: string;
  trajectoryPadding?: number;
}

function fakeMeasurementPlugin(
  calls: EvaluationCall[],
  scoreTable: Record<string, ScoreEntry>,
  paths: string[],
  afterMeasurement?: () => void,
): OperationDefinition<AgentbenchInput, AgentbenchOutput, JsonObject> {
  return {
    id: 'test.gepa-evaluator',
    contract: agentbenchContract,
    configSchema: { type: 'object' },
    async create(_config, services) {
      return {
        async execute(input, context) {
          const candidate = await context.readCandidate(input.candidateRef);
          const tree = object(
            await context.artifacts.readJson(candidate.artifactRef),
          );
          const files = decodeTree(tree);
          const key = paths.map((path) => files[path] ?? '').join('|');
          const originalEntry = scoreTable[key] ?? {
            scores: Object.fromEntries(
              input.taskIds.map((task: string) => [task, null]),
            ),
            status: 'unknown' as const,
          };
          const entry =
            originalEntry.byTaskSet?.[input.taskIds.slice().sort().join('|')] ??
            originalEntry;
          const status = entry.status ?? 'succeeded';
          calls.push({
            candidateRef: input.candidateRef,
            taskIds: [...input.taskIds],
            files,
          });
          await context.charge('evaluationRuns', 1);
          if (entry.error) throw new Error(entry.error);
          const emptyArtifact = (id: string) =>
            typedArtifact(
              id,
              { type: 'object' },
              // TypedArtifact needs a real artifact reference, not inline data.
              '',
            );
          void emptyArtifact;
          const provenance = typedArtifact(
            'test.gepa-provenance/v1',
            { type: 'object' },
            await services.artifacts.putJson({
              evaluator: 'deterministic-test',
              candidateRef: candidate.ref,
            }),
          );
          const conditions = typedArtifact(
            'test.gepa-conditions/v1',
            { type: 'object' },
            await services.artifacts.putJson({
              taskIds: input.taskIds,
              fixed: true,
            }),
          );
          const profile = typedArtifact(
            'test.gepa-profile/v1',
            { type: 'object' },
            await services.artifacts.putJson({ kind: 'controlled' }),
          );
          const definitionRef = await services.artifacts.putJson({
            id: 'score',
            description: 'Controlled per-task score',
            unit: 'ratio',
            valueKind: 'scalar',
            version: 1,
            aggregation: 'single point',
            mapping: entry.metricMapping ?? 'fixture',
          });
          const evidenceEntries = input.taskIds.map((task: string) => ({
            id: `trajectory-${task}`,
            kind: 'trajectory',
            artifactRef: null as string | null,
            mediaType: 'text/plain',
            sizeBytes: null,
            itemId: task,
            attemptId: null,
            access: 'execution',
            integrity: 'complete',
          }));
          const evidenceIndexRef = await services.artifacts.putJson({
            schemaVersion: 'rsi.measurement-evidence/v1',
            entries: evidenceEntries,
          });
          // Fill artifact references after creating the index fixture above.
          const catalog = object(
            await services.artifacts.readJson(evidenceIndexRef),
          );
          const withArtifacts = await Promise.all(
            (catalog.entries as unknown[]).map(async (raw) => {
              const item = object(raw);
              const task = string(item.itemId);
              item.artifactRef = await services.artifacts.putJson(
                fileTree({
                  'trajectory.jsonl': [
                    { role: 'user', content: `TASK_INPUT_MARKER ${task}` },
                    {
                      role: 'assistant',
                      content: `AGENT_OUTPUT_MARKER ${entry.marker ?? `output-${candidate.ref.slice(-6)}`}`,
                    },
                    ...Array.from(
                      { length: entry.trajectoryPadding ?? 0 },
                      (_, index) => ({
                        type: 'progress',
                        text: `Step ${index}: ${'execution detail '.repeat(8)}`,
                      }),
                    ),
                    { type: 'finished', text: `LATE_EXECUTION_MARKER ${task}` },
                  ]
                    .map((event) => JSON.stringify(event))
                    .join('\n'),
                }),
              );
              return item;
            }),
          );
          const finalEvidenceRef = await services.artifacts.putJson({
            schemaVersion: 'rsi.measurement-evidence/v1',
            entries: withArtifacts,
          });
          const items = await Promise.all(
            input.taskIds.map(async (task: string) => {
              const score = entry.scores[task] ?? null;
              const taskStatus = entry.statuses?.[task] ?? status;
              const available =
                typeof score === 'number' &&
                status === 'succeeded' &&
                taskStatus === 'succeeded';
              const metric = available
                ? {
                    definitionRef,
                    status: 'available' as const,
                    value: { kind: 'scalar' as const, value: score },
                    source: { artifactRef: finalEvidenceRef, pointer: '' },
                  }
                : {
                    definitionRef,
                    status: 'unavailable' as const,
                    value: null,
                    reason:
                      status === 'succeeded'
                        ? 'No valid scalar was produced'
                        : `Execution was ${status}`,
                    source: { artifactRef: finalEvidenceRef, pointer: '' },
                  };
              const feedback = {
                schemaVersion: 'rsi.evaluation-feedback/v1' as const,
                itemId: task,
                attemptId: null,
                executionStatus:
                  taskStatus === 'succeeded' ? 'completed' : taskStatus,
                scoreStatus: available
                  ? ('valid' as const)
                  : ('unknown' as const),
                passed: available ? score >= 0.5 : null,
                primaryReward: available ? 'score' : null,
                passThreshold: 0.5,
                checks: [
                  {
                    id: 'expected-output',
                    status: available ? 'pass' : 'unknown',
                    score,
                    reason:
                      'The expected output was observed in the execution evidence.',
                    source: { artifactRef: finalEvidenceRef, pointer: '' },
                  },
                ],
                checksComplete: true,
                diagnostics: [
                  {
                    kind: 'feedback',
                    code: null,
                    message: `feedback for ${task}`,
                    source: { artifactRef: finalEvidenceRef, pointer: '' },
                    truncated: false,
                  },
                ],
                truncated: false,
                source: { artifactRef: finalEvidenceRef, pointer: '' },
              };
              const evaluation = typedArtifact(
                'rsi.evaluation-feedback/v1',
                evaluationFeedbackSchema,
                await services.artifacts.putJson(feedback),
              );
              return {
                id: task,
                subject: { kind: 'task', id: task, parameters: null },
                status: taskStatus,
                coverage: taskStatus === 'succeeded' ? 'complete' : 'unknown',
                comparisonKey:
                  entry.itemComparisonKey === undefined
                    ? 'controlled'
                    : entry.itemComparisonKey,
                metrics: { score: metric },
                evaluation,
                evidenceIndexRef: finalEvidenceRef,
                details: provenance,
              };
            }),
          );
          const itemsRef = await services.artifacts.putJson({
            schemaVersion: 'rsi.measurement-items/v1',
            items,
          });
          const measurementRef = await context.recordMeasurement({
            schemaVersion: 'rsi.measurement/v1',
            ref: 'pending',
            experimentId: context.experimentId,
            callId: context.callId,
            candidateRef: candidate.ref,
            evaluator: {
              pluginId: 'test.gepa-evaluator',
              implementationDigest: 'deterministic-fixture',
            },
            startedAt: '2026-11-05T00:00:00Z',
            finishedAt: '2026-11-05T00:00:01Z',
            status,
            coverage: status === 'succeeded' ? 'complete' : 'unknown',
            comparisonKey:
              entry.comparisonKey === undefined
                ? 'controlled'
                : entry.comparisonKey,
            conditions,
            provenance,
            metrics: {},
            itemsRef,
            evidenceIndexRef: finalEvidenceRef,
            profile,
            diagnosticsRef: null,
            extensions: [],
          });
          afterMeasurement?.();
          return { measurementRef };
        },
        async dispose() {},
      };
    },
  };
}

type ReflectionCheck = (
  input: AgentInput,
  context: RuntimeContext,
  files: Record<string, string>,
) => Promise<void>;

function fakeAgentPlugin(
  calls: AgentCall[],
  proposals: Record<string, string | null>,
  modules: { id: string; path: string }[],
  reads: number,
  output?: JsonObject,
  edits?: Readonly<Record<string, string | null>>,
  inspectReflection?: ReflectionCheck,
): OperationDefinition<AgentInput, JsonObject, JsonObject> {
  return {
    id: 'test.gepa-agent',
    contract: agentContract,
    configSchema: { type: 'object' },
    async create() {
      return {
        async execute(input, context) {
          const review = await reviewMeasurements(
            input,
            context,
            'Inspect the training examples before proposing changes.',
          );
          if (review) return review;
          const projectFiles = decodeTree(
            object(
              await context.artifacts.readJson(
                await context.artifacts.capture(input.cwd),
              ),
            ),
          );
          const metadata = object(
            JSON.parse(string(projectFiles['context/input.json'])),
          );
          if (metadata.evidenceIndex === 'context/evolution/index.json') {
            assert.deepEqual(input.capture, ['candidate']);
            if (inspectReflection)
              await inspectReflection(input, context, projectFiles);
            else
              assert.ok(
                input.tools?.some((tool) => tool.name === 'session_query'),
              );
            assert.ok(!('memory' in input));
            return { text: 'No evolution edit for this window' };
          }
          const evidence = object(
            JSON.parse(string(projectFiles['context/measurements.json'])),
          );
          const constraints = object(metadata.editConstraints);
          const pathsAllowed = constraints.allowedPaths;
          if (!Array.isArray(pathsAllowed) || pathsAllowed.length !== 1)
            throw new Error('GEPA mutation must authorize exactly one module');
          const pattern = string(pathsAllowed[0]);
          const module = modules.find((module) =>
            matchesGlob(module.path, pattern),
          );
          if (!module)
            throw new Error(`Unknown GEPA module pattern: ${pattern}`);
          const { id: moduleId, path } = module;
          const files = Object.fromEntries(
            Object.entries(projectFiles)
              .filter(([path]) => path.startsWith('candidate/'))
              .map(([path, content]) => [
                path.slice('candidate/'.length),
                content,
              ]),
          );
          const paths = Object.keys(files).sort();
          for (let index = 0; index < reads; index++) {
            const path = paths[index % paths.length];
            if (path === undefined || typeof files[path] !== 'string')
              throw new Error('controlled Agent candidate file is unavailable');
          }
          calls.push({
            moduleId,
            request: input,
            metadata,
            evidence,
            projectFiles,
            candidateFiles: files,
          });
          const proposed = proposals[moduleId];
          for (const [changedPath, content] of Object.entries(
            edits ?? (typeof proposed === 'string' ? { [path]: proposed } : {}),
          )) {
            const destination = join(input.cwd, 'candidate', changedPath);
            if (content === null) await rm(destination);
            else {
              await mkdir(dirname(destination), { recursive: true });
              await writeFile(destination, content);
            }
          }
          return output ?? { text: 'controlled proposal' };
        },
        async dispose() {},
      };
    },
  };
}

export async function runGepa(options: {
  seed: number;
  maxRounds: number;
  maxRollouts: number;
  minibatchSize?: number;
  paretoSize?: number;
  feedbackSampling?: 'random' | 'coverage-first';
  crossoverEvery?: number;
  feedbackTasks: string[];
  selectionTasks: string[];
  scoreTable: Record<string, ScoreEntry>;
  proposals: Record<string, string | null>;
  reads?: number;
  agentOutput?: JsonObject;
  agentEdits?: Readonly<Record<string, string | null>>;
  baselineFiles?: Record<string, string>;
  editConstraints?: JsonObject;
  modules?: { id: string; path: string }[];
  bindingNames?: { evaluator: string; proposer: string; agent: string };
  realAgentEndpoint?: string;
  evolution?: 'custom' | 'builtin-agents' | 'reflection-only';
  inspectReflection?: ReflectionCheck;
  reflectionWindow?: 'incremental' | 'cumulative';
  resumeAfterEvaluation?: number;
  editWorkspaceFailures?: number;
  restartOnResume?: boolean;
  signal?: AbortSignal;
  onFailure?: (
    snapshot: JsonObject,
    calls: { evaluationCalls: EvaluationCall[]; agentCalls: AgentCall[] },
  ) => Promise<void>;
}): Promise<{
  output: JsonObject;
  evaluationCalls: EvaluationCall[];
  agentCalls: AgentCall[];
  manager: Manager;
  root: string;
  interrupted: JsonObject | null;
  interruptions: JsonObject[];
}> {
  const root = await mkdtemp(join(tmpdir(), 'rsi-gepa-runtime-'));
  const registry = new Registry();
  const evaluationCalls: EvaluationCall[] = [];
  const agentCalls: AgentCall[] = [];
  const interruption =
    options.resumeAfterEvaluation === undefined ? null : new AbortController();
  const editFailure = new Error('controlled GEPA edit workspace failure');
  let failuresRemaining = options.editWorkspaceFailures ?? 0;
  const createManager = (): Manager => {
    return new Manager({
      registry,
      rootDirectory: root,
      workspacesFor(_id, artifacts) {
        const workspaces = new FileWorkspaces(
          join(root, '.rsi', 'workspaces'),
          artifacts,
        );
        const create = workspaces.create.bind(workspaces);
        workspaces.create = async (ref, parent) => {
          // The Proposer creates its edit workspace after the Agent has returned.
          if (parent !== undefined && failuresRemaining > 0) {
            failuresRemaining--;
            throw editFailure;
          }
          return create(ref, parent);
        };
        return workspaces;
      },
    });
  };
  let manager = createManager();
  const baselineFiles = options.baselineFiles ?? { 'a.md': 'A0', 'b.md': 'B0' };
  const modules = options.modules ?? [
    { id: 'a', path: 'a.md' },
    { id: 'b', path: 'b.md' },
  ];
  registry.registerOperation(fakeApplication);
  registry.registerOperation(
    fakeMeasurementPlugin(
      evaluationCalls,
      options.scoreTable,
      Object.keys(baselineFiles),
      () => {
        if (
          interruption &&
          !interruption.signal.aborted &&
          evaluationCalls.length === options.resumeAfterEvaluation
        )
          interruption.abort(
            new Error('controlled GEPA checkpoint interruption'),
          );
      },
    ),
  );
  if (options.realAgentEndpoint) registry.registerOperation(piDefinition);
  else
    registry.registerOperation(
      fakeAgentPlugin(
        agentCalls,
        options.proposals,
        modules,
        options.reads ?? 0,
        options.agentOutput,
        options.agentEdits,
        options.inspectReflection,
      ),
    );
  registry.registerOperation(paretoEvolutionProposerDefinition);
  registry.registerOperation(proposerDefinition);
  if (
    options.evolution === 'builtin-agents' ||
    options.evolution === 'reflection-only'
  ) {
    await writeFile(
      join(root, 'reflection.yaml'),
      stringify({
        trigger: { on: 'loop', every: 1 },
        evidence: {
          includeSteps: ['proposal', 'proposal_evaluation'],
          window: options.reflectionWindow,
        },
        targets: { include: { proposer: '*' } },
      }),
    );
    registerMemory(registry);
    registry.registerOperation(reflectionDefinition);
  }
  if (options.evolution === 'custom') {
    await writeFile(
      join(root, 'memory.yaml'),
      stringify({
        implementation: { ref: 'test.gepa-memory' },
        trigger: { on: 'after-step', step: 'evaluate_parent' },
        evidence: { includeSteps: ['evaluate_parent'] },
      }),
    );
    await writeFile(
      join(root, 'reflection.yaml'),
      stringify({
        implementation: { ref: 'test.gepa-reflection' },
        trigger: { on: 'after-step', step: 'optimize', every: 1 },
        targets: { include: { proposer: ['prompt'] } },
      }),
    );
    registry.registerOperation({
      id: 'test.gepa-memory',
      contract: memoryContract,
      configSchema: { type: 'object' },
      async create() {
        return {
          async execute(input) {
            assert.ok(Array.isArray(object(input).overview));
            return {
              status: 'no-change',
              taskCount: 0,
              findingCount: 0,
              globalMemoryVersion: null,
              reason: 'No reusable finding.',
            };
          },
          async dispose() {},
        };
      },
    });
    registry.registerOperation({
      id: 'test.gepa-reflection',
      contract: reflectionContract,
      configSchema: { type: 'object' },
      async create() {
        return {
          async execute() {
            return {
              status: 'no-change',
              proposal: null,
              reason: 'Existing guidance covers this window',
            };
          },
          async dispose() {},
        };
      },
    });
  }
  const bindingNames = options.bindingNames ?? {
    evaluator: 'evaluator',
    proposer: 'proposer',
    agent: 'agent',
  };
  let policyId = 'policy.gepa';
  let policyPath = resolve('src/policies/gepa/policy.yaml');
  if (options.bindingNames) {
    const policy = object(await readPolicyDocument(policyPath));
    const requirements = object(policy.require);
    const defaultProposer = object(
      object(object(policy.defaults).bindings).proposer,
    );
    const proposerConfig = object(defaultProposer.config);
    policyId = 'policy.gepa-custom-routes';
    policy.id = policyId;
    policy.require = {
      evolutionProposer: requirements.evolutionProposer!,
      [bindingNames.evaluator]: requirements.evaluator!,
      [bindingNames.proposer]: requirements.proposer!,
      [bindingNames.agent]: requirements.agent!,
    };
    policy.defaults = {
      bindings: {
        evolutionProposer: {
          plugin: paretoEvolutionProposerDefinition.id,
          config: {},
        },
        [bindingNames.proposer]: {
          ...defaultProposer,
          config: {
            ...proposerConfig,
            agentRef: bindingNames.agent,
            prompt: resolve('src/policies/gepa', string(proposerConfig.prompt)),
          },
        },
      },
    };
    const renameUses = (value: unknown): void => {
      if (Array.isArray(value)) {
        for (const entry of value) renameUses(entry);
      } else if (value !== null && typeof value === 'object') {
        const entry = object(value);
        if (entry.use === 'evaluator') entry.use = bindingNames.evaluator;
        if (entry.use === 'proposer') entry.use = bindingNames.proposer;
        for (const child of Object.values(entry)) renameUses(child);
      }
    };
    renameUses(policy.steps);
    policyPath = join(root, 'custom-policy.yaml');
    await writeFile(policyPath, stringify(policy));
  }
  registry.registerPolicy(policyId, policyPath);
  const recipePath = join(root, 'recipe.yaml');
  await writeFile(
    recipePath,
    stringify({
      schemaVersion: 'rsi.recipe/v1',
      watchdog: false,
      id: 'gepa-runtime-test',
      application: {
        plugin: fakeApplication.id,
        config: { files: baselineFiles },
      },
      ...(options.evolution === 'custom'
        ? {
            memory: { configFile: './memory.yaml' },
            reflection: { configFile: './reflection.yaml' },
          }
        : options.evolution === undefined
          ? { memory: false, reflection: false }
          : {
              ...(options.evolution === 'reflection-only'
                ? { memory: false }
                : {}),
              reflection: { configFile: './reflection.yaml' },
            }),
      policy: {
        id: policyId,
        input: { candidateRef: '${{ application.initialCandidate }}' },
        config: {
          dataset: {
            trainTaskIds: options.feedbackTasks,
            validationTaskIds: options.selectionTasks,
          },
        },
      },
      bindings: {
        evolutionProposer: {
          config: {
            maxRounds: options.maxRounds,
            maxRollouts: options.maxRollouts,
            minibatchSize: options.minibatchSize ?? 2,
            paretoSize: options.paretoSize ?? 2,
            ...(options.feedbackSampling
              ? { feedbackSampling: options.feedbackSampling }
              : {}),
            seed: options.seed,
            crossoverEvery: options.crossoverEvery ?? 3,
            modules,
            goal: 'Improve both modules.',
            ...(options.editConstraints
              ? { editConstraints: options.editConstraints }
              : {}),
          },
        },
        [bindingNames.evaluator]: { plugin: 'test.gepa-evaluator', config: {} },
        [bindingNames.agent]: options.realAgentEndpoint
          ? {
              plugin: 'agent.pi',
              config: {
                model: 'fixture',
                executionTimeoutMs: 30000,
                base_url: options.realAgentEndpoint,
                api_key: '${GEPA_LOCAL_FIXTURE_KEY}',
                maxTokens: 4096,
                contextWindow: 32768,
                thinkingLevel: 'off',
                retries: 0,
                timeoutMs: 10000,
              },
            }
          : { plugin: 'test.gepa-agent', config: {} },
      },
      budget: {
        operations: 1000,
        evaluationRuns: 100,
        elapsedWallMs: 60000,
      },
    }),
  );
  let record: JsonObject;
  let interrupted: JsonObject | null = null;
  const interruptions: JsonObject[] = [];
  let resume = false;
  try {
    const signals = [options.signal, interruption?.signal].filter(
      (signal): signal is AbortSignal => signal !== undefined,
    );
    while (true) {
      try {
        record = await manager.run(recipePath, {
          id: 'gepa-runtime',
          ...(resume
            ? { resume: true }
            : signals.length
              ? { signal: AbortSignal.any(signals) }
              : {}),
        });
        break;
      } catch (error) {
        if (error !== editFailure && (resume || !interruption?.signal.aborted))
          throw error;
        interrupted = await manager.get('gepa-runtime');
        interruptions.push(interrupted);
        if (options.restartOnResume) {
          await manager.dispose();
          manager = createManager();
        }
        resume = true;
      }
    }
  } catch (error) {
    if (options.onFailure)
      await options.onFailure(await manager.get('gepa-runtime'), {
        evaluationCalls,
        agentCalls,
      });
    await manager.dispose();
    await registry.dispose();
    await rm(root, { recursive: true, force: true });
    throw error;
  }
  return {
    output: object(record.output),
    evaluationCalls,
    agentCalls,
    manager,
    root,
    interrupted,
    interruptions,
  };
}
