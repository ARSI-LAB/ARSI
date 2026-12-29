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

import { evaluationResources } from '../../src/plugins/evaluator-agentbench/schema.js';
import { readFile } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import type { JsonObject } from '../../src/contracts/index.js';
import { digest, object, string, strings } from '../../src/shared/json.js';
import { readYaml } from '../../src/shared/yaml.js';
import { readArtifactFiles } from '../../src/runtime/storage/index.js';
export type OfficeProtocol = {
  digest: string;
  train: string[];
  validation: string[];
  test: string[];
  metric: string;
};
export type Phase = 'directed' | 'autonomous';
type Score = {
  candidate: string;
  measurement: string;
  ids: string[];
  rewards: number[];
};
type PluginReceipt = {
  revision: string;
  binding: string;
  artifact: string;
  contract: string;
  loaded: boolean;
  built: boolean;
  activated: boolean;
  action: string;
  implementation: string;
  attempts: {
    id: string;
    attemptId: string;
    path: string;
    consumer?: string;
    consumerAttemptId?: string;
    consumerPath?: string;
    consumerBinding?: string;
    trainingMeasurement?: string;
    agentCall?: string;
    candidate?: string;
  }[];
};
export type RunReceipt = {
  phase: Phase;
  id: string;
  protocol: string;
  completed: boolean;
  submissions: string[];
  training: Score[];
  selected?: string;
  validations: Score[];
  businessTaskCount?: number;
  test?: Score;
  skills: string[];
  plugins: PluginReceipt[];
  usage: JsonObject;
  elapsedMs: number;
  repairs?: JsonObject[];
  failures?: number;
  buildMs?: number | null;
  testMs?: number | null;
  policyChanges?: JsonObject[];
};
function metrics(item: Score) {
  const denominator = item.rewards.length;
  const successes = item.rewards.filter((v) => v === 1).length;
  return {
    measurement: item.measurement,
    candidate: item.candidate,
    meanReward: item.rewards.reduce((a, b) => a + b, 0) / denominator,
    successes,
    denominator,
    successRate: successes / denominator,
  };
}
function scoreMatches(item: Score, ids: string[]): boolean {
  return (
    !!item.measurement &&
    !!item.candidate &&
    digest(item.ids) === digest(ids) &&
    item.rewards.length === ids.length &&
    ids.length > 0 &&
    item.rewards.every((v) => Number.isFinite(v) && v >= 0 && v <= 1)
  );
}
function report(protocol: OfficeProtocol, run: RunReceipt) {
  const selected = run.validations.find(
    (score) => score.candidate === run.selected,
  );
  let matched =
    run.completed &&
    run.protocol === protocol.digest &&
    run.submissions.length === run.validations.length &&
    run.submissions.length > 0 &&
    new Set(run.submissions).size === run.submissions.length;
  const measurements = new Set<string>();
  for (const [index, decision] of run.validations.entries()) {
    if (
      decision.candidate !== run.submissions[index] ||
      !scoreMatches(decision, protocol.validation) ||
      measurements.has(decision.measurement)
    )
      matched = false;
    measurements.add(decision.measurement);
  }
  const test = run.test;
  const protocolMatched =
    matched &&
    !!test &&
    test.candidate === selected?.candidate &&
    scoreMatches(test, protocol.test) &&
    !measurements.has(test.measurement);
  const active = run.plugins.filter(
    (p) =>
      p.built &&
      p.loaded &&
      p.activated &&
      p.artifact &&
      p.revision &&
      p.contract,
  );
  const used = active.flatMap((p) =>
    p.attempts
      .filter(
        (a) =>
          a.id &&
          a.attemptId &&
          a.path &&
          a.consumer &&
          a.consumer !== a.id &&
          a.consumerAttemptId &&
          a.consumerPath &&
          a.consumerBinding,
      )
      .map((a) => ({ ...a, action: p.action })),
  );
  const charged =
    run.usage.evaluationTasks ===
    (run.businessTaskCount ?? run.training.length * protocol.train.length) +
      run.validations.length * protocol.validation.length +
      protocol.test.length;
  const directedAcceptance =
    run.phase === 'directed' &&
    protocolMatched &&
    charged &&
    used.some(
      (a) =>
        a.action === 'add' &&
        !!a.agentCall &&
        !!a.trainingMeasurement &&
        run.training.some(
          (m) =>
            m.measurement === a.trainingMeasurement &&
            scoreMatches(m, protocol.train),
        ) &&
        a.consumerBinding === 'proposer' &&
        !!a.candidate &&
        run.submissions.indexOf(a.candidate) > 0,
    );
  return {
    id: run.id,
    phase: run.phase,
    completed: run.completed,
    protocolMatched,
    directedAcceptance,
    engineeringSuccess: active.length > 0,
    observedUse: used.length ? 'confirmed' : 'unknown',
    pluginChanges: run.plugins.filter((p) => p.activated).length,
    plugins: run.plugins,
    policyChanges: run.policyChanges ?? [],
    skills: [
      ...new Set(
        run.skills.filter((path) =>
          /^plugins\/office-base\/skills\/[^/]+\/SKILL\.md$/.test(path),
        ),
      ),
    ].sort(),
    internalTraining: run.training
      .filter((t) => scoreMatches(t, protocol.train))
      .map(metrics),
    validations: matched ? run.validations.map(metrics) : [],
    validation: matched && selected ? metrics(selected) : null,
    test: protocolMatched && test ? metrics(test) : null,
    unverifiedSubmissions: run.submissions.filter(
      (c) => !run.validations.some((d) => d.candidate === c),
    ),
    elapsedMs: run.elapsedMs,
    buildMs: run.buildMs ?? null,
    testMs: run.testMs ?? null,
    failures: run.failures ?? 0,
    repairs: run.repairs ?? [],
    usage: run.usage,
    knownTokens: typeof run.usage.tokens === 'number' ? run.usage.tokens : null,
  };
}
export type G3Report = {
  groups: ['G3'];
  metric: string;
  runs: ReturnType<typeof report>[];
};
export function summarizeG3(
  protocol: OfficeProtocol,
  receipts: readonly RunReceipt[],
): G3Report {
  const all = [...protocol.train, ...protocol.validation, ...protocol.test];
  if (
    new Set(all).size !== all.length ||
    protocol.metric !== 'meanReward' ||
    new Set(receipts.map((r) => r.id)).size !== receipts.length ||
    new Set(receipts.map((r) => r.phase)).size !== receipts.length
  )
    throw new Error('Invalid G3 protocol or duplicate experiment');
  return {
    groups: ['G3'],
    metric: protocol.metric,
    runs: receipts.map((run) => report(protocol, run)),
  };
}
function positive(v: unknown): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1)
    throw new Error('Expected a positive G3 limit');
  return v;
}
function equal(actual: unknown, expected: unknown, label: string): void {
  if (
    actual === undefined ||
    expected === undefined ||
    digest(actual) !== digest(expected)
  )
    throw new Error('G3 manifest mismatch for ' + label);
}
export type OfficeStage = {
  id: string;
  path: string;
  rounds: number;
  tasks: number;
  hours: number;
};
export type G3Manifest = {
  protocol: OfficeProtocol;
  directed: OfficeStage;
  autonomous: OfficeStage;
  extension: string;
};
export async function validateManifest(
  raw: unknown,
  directory: string,
): Promise<G3Manifest> {
  const m = object(raw, 'G3 manifest');
  equal(m.schemaVersion, 'arsi.g3/v1', 'schemaVersion');
  const protocol = object(m.protocol);
  const split = object(protocol.splits);
  const train = strings(split.train),
    validation = strings(split.validation),
    test = strings(split.test);
  const ids = [...train, ...validation, ...test];
  if (
    !train.length ||
    !validation.length ||
    !test.length ||
    ids.some((id) => !id.startsWith('workbuddy/')) ||
    ids.length !== new Set(ids).size
  )
    throw new Error('Invalid Office split');
  equal(
    protocol.dataset,
    { id: 'workbuddy-office', version: 'wb-bench-office-v1.0' },
    'Office dataset',
  );
  equal(
    protocol.scoring,
    { rule: 'mean', metric: 'meanReward', range: [0, 1] },
    'scoring',
  );
  equal(protocol.schedule, { every: 1 }, 'validation schedule');
  equal(protocol.coverage, { repeats: 1, missing: 'block' }, 'coverage');
  equal(protocol.feedback ?? [], [], 'feedback');
  equal(
    object(protocol.evaluator).plugin,
    'evaluator.agentbench',
    'official evaluator',
  );
  const original = resolve('examples/harness/dsh-gepa/baseline');
  const bundle = digest(await readArtifactFiles(original));
  equal(m.bundleDigest, bundle, 'original Bundle');
  const extension = resolve(directory, string(m.extension));
  equal(
    digest(await readFile(join(extension, 'index.mjs'), 'utf8')),
    m.extensionDigest,
    'training adapter',
  );
  const model = string(m.model),
    version = string(m.dshVersion),
    concurrency = positive(m.concurrency);
  const search = object(m.searchDataset);
  equal(search.trainTaskIds, train, 'training split');
  const publicValidation = strings(search.validationTaskIds);
  const publicTest = strings(search.testTaskIds ?? []);
  const tasks = [...ids, ...publicValidation, ...publicTest];
  if (!publicValidation.length || tasks.length !== new Set(tasks).size)
    throw new Error('Business and hidden task IDs must be disjoint');
  async function stage(phase: Phase): Promise<OfficeStage> {
    const declaration = object(m[phase]);
    const path = resolve(directory, string(declaration.recipe));
    const root = dirname(path);
    const id = string(declaration.id);
    if (!/^[\w][\w.-]+$/.test(id)) throw new Error('Invalid experiment ID');
    const rounds = positive(declaration.rounds),
      tasks = positive(declaration.tasks),
      hours = positive(declaration.hours);
    const data = await readYaml(path);
    equal(digest(data), declaration.recipeDigest, 'Recipe');
    const policy = object(data.policy),
      config = object(policy.config);
    equal(policy.id, 'policy.wikiskill', 'Policy');
    equal(config.maxRounds, rounds, 'rounds');
    equal(config.dataset, search, 'task IDs');
    equal(object(data.policyExecution).trust, 'strategy', 'trust');
    equal(data.evaluationProtocol, protocol, 'evaluation protocol');
    equal(object(data.watchdog).mode, 'repair', 'Watchdog');
    const app = object(data.application);
    equal(app.plugin, 'application.harness', 'Application');
    const appConfig = object(app.config);
    equal(
      digest(
        await readArtifactFiles(
          resolve(root, string(object(appConfig.baseline).directory)),
        ),
      ),
      bundle,
      'Bundle',
    );
    const target = await readYaml(
      resolve(root, string(object(appConfig.target).schema)),
    );
    equal(digest(target), m.targetDigest, 'Skill target');
    if (
      !Array.isArray(target.entries) ||
      target.entries.length !== 1 ||
      object(target.entries[0]).path !== 'plugins/office-base/skills'
    )
      throw new Error('Office Skill target required');
    const bindings = object(data.bindings);
    const evaluator = object(bindings.evaluator);
    equal(evaluator.plugin, 'evaluator.office-training', 'training evaluator');
    equal(
      evaluator.config,
      object(protocol.evaluator).config,
      'grader configuration',
    );
    const grading = object(evaluator.config);
    const benchmark = object(grading.benchmark);
    const [dataset] = evaluationResources(grading);
    if (!dataset) throw new Error('G3 requires a local locked dataset');
    equal(
      digest(await readArtifactFiles(dataset.reference)),
      m.datasetDigest,
      'Office source snapshot',
    );
    equal(benchmark.name, 'workbuddy', 'benchmark');
    equal(benchmark.scenario, 'office', 'scenario');
    equal(
      object(benchmark.config).dataset,
      object(protocol.dataset).version,
      'dataset',
    );
    equal(
      object(object(object(object(grading.evaluation).solver).config).runtime)
        .version,
      version,
      'DSH version',
    );
    equal(
      object(object(grading.services).default).model,
      model,
      'solver model',
    );
    equal(
      object(object(bindings.agent).config).model,
      model,
      'optimizer model',
    );
    equal(object(grading.environment).name, 'docker', 'environment');
    equal(object(grading.scheduler).concurrency, concurrency, 'concurrency');
    if (
      object(grading.evaluation).includeTaskAnswer ||
      object(grading.run).includeTaskAnswer
    )
      throw new Error('Answer disclosure is forbidden');
    const memory = await readYaml(
      resolve(root, string(object(data.memory).configFile)),
    );
    const reflection = await readYaml(
      resolve(root, string(object(data.reflection).configFile)),
    );
    equal(digest(memory), m.memoryDigest, 'Wiki Memory');
    equal(digest(reflection), m.reflectionDigest, 'Reflection');
    for (const helper of [memory, reflection])
      equal(
        helper.evidence,
        { view: 'training', includeSteps: ['train', 'propose'] },
        'training evidence',
      );
    const permissions = object(reflection.permissions ?? {});
    if (
      permissions.policy === false ||
      object(permissions.plugins ?? {}).create === false
    )
      throw new Error('G3 requires Policy editing and plugin creation');
    equal(
      digest(await readFile(resolve(root, string(reflection.goal)), 'utf8')),
      declaration.goalDigest,
      'phase goal',
    );
    const budget = object(data.budget);
    equal(budget.elapsedWallMs, hours * 3600000, 'duration');
    equal(budget.evaluationTasks, tasks, 'task budget');
    equal(budget.evaluationRuns, 2 * rounds + 2, 'run budget');
    equal(
      tasks,
      rounds * train.length +
        (rounds + 1) * (validation.length + publicValidation.length) +
        test.length +
        publicTest.length,
      'full evaluation coverage',
    );
    return { id, path, rounds, tasks, hours };
  }
  const directed = await stage('directed'),
    autonomous = await stage('autonomous');
  if (
    directed.id === autonomous.id ||
    directed.path === autonomous.path ||
    object(m.directed).goalDigest === object(m.autonomous).goalDigest
  )
    throw new Error('Both G3 phases require independent inputs');
  return {
    directed,
    autonomous,
    extension,
    protocol: {
      digest: digest(protocol),
      metric: 'meanReward',
      train,
      validation,
      test,
    },
  };
}
