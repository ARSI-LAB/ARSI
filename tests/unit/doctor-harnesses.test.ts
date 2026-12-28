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

import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import type { JsonObject, JsonValue } from '../../src/contracts/index.js';
import { createRuntime, type Runtime } from '../../src/runtime/context.js';
import { Recipe } from '../../src/runtime/loaders/recipe.js';
import { doctorRecipe } from '../../src/runtime/doctor/index.js';
import { Evaluator } from 'arsi-evaluator';
import type {
  SdkDoctorOptions,
  SdkDoctorRunner,
} from '../../src/plugins/shared/evaluator-adapter/doctor-sdk.js';
import type { DoctorReport } from '../../src/contracts/index.js';
import { object } from '../../src/shared/json.js';

function selectedTasks(value: JsonValue): string[] {
  if (Array.isArray(value)) return value.flatMap(selectedTasks);
  if (value !== null && typeof value === 'object')
    return Object.entries(value).flatMap(([key, child]) =>
      /taskIds$/i.test(key) && Array.isArray(child)
        ? child.filter((item): item is string => typeof item === 'string')
        : selectedTasks(child),
    );
  return [];
}

async function fixture(
  t: TestContext,
  name: string,
): Promise<{
  root: string;
  path: string;
  runtime: Runtime;
  recipe: Recipe;
  data: JsonObject;
  calls: { config: JsonObject; options: SdkDoctorOptions }[];
  runner: SdkDoctorRunner;
  setEvaluator(runner: SdkDoctorRunner): void;
}> {
  const root = await mkdtemp(
    join(await realpath(tmpdir()), `rsi-doctor-${name}-`),
  );
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(
        JSON.stringify({
          data: [{ id: 'doctor-fixture-model' }, { id: 'deepseek-v4.1-flash' }],
        }),
      ),
  );
  const variables = {
    MODEL_NAME: 'doctor-fixture-model',
    EVALUATOR_MODEL_NAME: 'doctor-fixture-model',
    MODEL_ENDPOINT: 'http://localhost:1234/v1',
    MODEL_API_KEY: 'doctor-harness-fixture-key-never-print',
    GEPA_WORKBUDDY_SOURCE: join(root, 'dataset'),
    GEPA_WORKBUDDY_CACHE: join(root, 'cache'),
    EVALUATOR_NETWORK_CONFIG: join(root, 'network.yaml'),
  };
  const previous = Object.fromEntries(
    Object.keys(variables).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, variables);
  if (name === 'dsh-gepa') delete process.env.MODEL_NAME;
  let selectedRunner: SdkDoctorRunner;
  t.mock.method(Evaluator.prototype, 'doctor', (options: SdkDoctorOptions) =>
    selectedRunner(options),
  );
  const runtime = await createRuntime({
    homeDirectory: false,
    rootDirectory: root,
  });
  t.after(async () => {
    await runtime.dispose();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  });
  await writeFile(variables.EVALUATOR_NETWORK_CONFIG, '{}\n');
  const recipe = await Recipe.load(
    resolve(`examples/harness/${name}/recipe.yaml`),
    runtime.registry,
  );
  const data = recipe.toJSON();
  object(data.reflection).configFile = resolve(
    `examples/harness/${name}/reflection.yaml`,
  );
  const ids = [...new Set(selectedTasks(recipe.policyConfig))];
  assert.ok(ids.length > 0);
  const dataset = join(root, 'dataset');
  for (const [index, id] of ids.entries()) {
    const directory = join(dataset, 'tasks', String(index));
    await mkdir(join(directory, 'environment'), { recursive: true });
    await mkdir(join(directory, 'tests'));
    await writeFile(
      join(directory, 'task.toml'),
      `[task]\nname=${JSON.stringify(id)}\n[environment]\ndocker_image="doctor-task:cached"\nworkdir="/app"\ncpus=1\nmemory="32m"\n`,
    );
    await writeFile(
      join(directory, 'instruction.md'),
      'Deterministic local preflight metadata only.',
    );
    await writeFile(join(directory, 'tests/test.sh'), 'exit 0\n');
  }
  // Keep the real benchmark alias/version, selected task IDs, Application and
  // Policy resource origins. Only external dataset availability is substituted.
  const evaluator = object(object(data.bindings).evaluator);
  const config = object(evaluator.config);
  const benchmark = object(config.benchmark);
  const benchmarkConfig = object(benchmark.config ?? {});
  benchmark.config = {
    ...benchmarkConfig,
    cacheDir: join(root, 'cache'),
    source: { kind: 'local', path: dataset },
    tasks: {
      ...object(benchmarkConfig.tasks ?? {}),
      root: 'tasks',
      id: 'task.name',
      expectedCount: ids.length,
    },
  };
  const path = join(root, 'recipe.json');
  await writeFile(path, JSON.stringify(data));
  const calls: { config: JsonObject; options: SdkDoctorOptions }[] = [];
  const runner: SdkDoctorRunner = async (options) => {
    calls.push({
      config: object(JSON.parse(await readFile(options.configPath, 'utf8'))),
      options,
    });
    return {
      checks: [
        {
          name: 'SDK prerequisites',
          status: 'passed',
          detail: 'SDK received the selected evaluation configuration.',
        },
      ],
      network: {
        status: 'passed',
        probes: [
          {
            name: 'runtime model route',
            status: 'passed',
            evidence: 'HTTP 200',
          },
        ],
      },
    };
  };
  selectedRunner = runner;
  return {
    root,
    path,
    runtime,
    recipe,
    data,
    calls,
    runner,
    setEvaluator(runner) {
      selectedRunner = runner;
    },
  };
}

function verifyReport(report: DoctorReport): void {
  assert.equal(
    new Set(report.checks.map((check) => check.id)).size,
    report.checks.length,
  );
  assert.ok(
    !JSON.stringify(report).includes('doctor-harness-fixture-key-never-print'),
  );
}

const independentChecks = {
  'dsh-harness2': 'selector.prepare-project',
  'dsh-wikiskill': 'selector.configuration',
  'dsh-gepa': 'proposer.prepare-project',
};

for (const name of ['dsh-harness2', 'dsh-wikiskill', 'dsh-gepa'] as const) {
  test(`${name} doctor exercises its real baseline, Target and effective Policy resources`, async (t) => {
    const f = await fixture(t, name);
    const originalTarget = object(f.recipe.application.config.target).schema;
    assert.equal(typeof originalTarget, 'string');
    const targetBefore = await readFile(String(originalTarget));
    const report = await doctorRecipe(f.runtime, f.path);
    assert.equal(report.recipeId, f.recipe.id);
    assert.equal(
      report.checks.filter(({ status }) => status === 'failed').length,
      0,
      JSON.stringify(
        report.checks.filter((check) => check.status === 'failed'),
      ),
    );
    for (const id of [
      'application.baseline',
      'application.verify-harness',
      'application.acquire-instance',
      'agent.model-config',
      'agent.model-access',
      'evaluator.configuration',
      'evaluator.sdk-doctor',
      'evaluator.sdk.coverage',
      'evaluator.sdk.network',
      'memory.binding.agentRef',
      'memory.prompts',
      'memory.library',
      'reflection.binding.agentRef',
      'reflection.prepare-project',
      independentChecks[name],
    ])
      assert.equal(
        report.checks.find((check) => check.id === id)?.status,
        'passed',
        `${name}: ${id}`,
      );
    if (name === 'dsh-harness2') {
      assert.equal(
        report.checks.find(
          (check) => check.id === 'domainProposer.prepare-project',
        )?.status,
        'passed',
      );
    }
    if (name === 'dsh-gepa')
      assert.equal(
        report.checks.find(
          (check) => check.id === 'evolutionProposer.baseline-modules',
        )?.status,
        'passed',
      );
    assert.deepEqual(await readFile(String(originalTarget)), targetBefore);
    assert.deepEqual(await f.runtime.manager.list(), []);
    assert.deepEqual(await f.runtime.context.facts.list('measurements'), []);
    await assert.rejects(access(join(f.root, '.rsi')));
    assert.equal(f.calls.length, 1);
    assert.deepEqual(object(f.calls[0].config.run).unitIds, [
      ...new Set(selectedTasks(f.recipe.policyConfig)),
    ]);
    assert.equal(
      f.calls[0].options.env.MODEL_API_KEY,
      'doctor-harness-fixture-key-never-print',
    );
    const evaluatorConfig = object(
      object(object(f.data.bindings).evaluator).config,
    );
    assert.deepEqual(
      object(f.calls[0].config.services),
      evaluatorConfig.services,
    );
    assert.equal(
      report.checks.find((check) => check.id === 'evaluator.model-access')
        ?.status,
      'unchecked',
    );
    verifyReport(report);
  });

  test(`${name} missing baseline or Target preserves independent plugin checks`, async (t) => {
    const f = await fixture(t, name);
    for (const missing of ['baseline', 'target'] as const) {
      const data = structuredClone(f.data);
      const config = object(object(data.application).config);
      const resource = join(f.root, `missing-${missing}`);
      const directory = resource + sep;
      if (missing === 'baseline') {
        config.baseline = { directory };
        f.setEvaluator(async (options) => ({
          ...object(await f.runner(options)),
          checks: [
            {
              name: 'Solver resources',
              status: 'failed',
              detail:
                'The SDK could not access the configured Solver resources.',
            },
          ],
        }));
      } else {
        config.target = { schema: resource };
        f.setEvaluator(f.runner);
      }
      await writeFile(f.path, JSON.stringify(data));
      const report = await doctorRecipe(f.runtime, f.path);
      const resourceId =
        missing === 'baseline'
          ? 'application.resource.baseline.directory'
          : 'application.resource.target.schema';
      const failure = report.checks.find((check) => check.id === resourceId);
      assert.equal(failure?.status, 'failed');
      assert.ok(failure.reason?.includes(resource));
      const skipped = report.checks.find(
        (check) => check.id === 'application.plugin',
      );
      assert.equal(skipped?.status, 'unchecked');
      assert.match(skipped.reason ?? '', /declared prerequisite failed/);
      assert.equal(
        report.checks.find((check) => check.id === independentChecks[name])
          ?.status,
        'passed',
      );
      assert.equal(
        report.checks.find((check) => check.id === 'evaluator.sdk-doctor')
          ?.status,
        missing === 'baseline' ? 'failed' : 'passed',
      );
      if (missing === 'baseline') {
        const sdkFailure = report.checks.find(
          (check) => check.id === 'evaluator.sdk-doctor',
        );
        assert.equal(sdkFailure?.status, 'failed');
        assert.match(
          JSON.stringify(sdkFailure.details),
          /The SDK could not access the configured Solver resources/,
        );
        assert.equal(
          report.checks.find((check) => check.id === 'evaluator.sdk.network')
            ?.status,
          'unchecked',
        );
        assert.match(
          sdkFailure.reason ?? '',
          /correct application\.config\.baseline\.directory/,
        );
        if (name === 'dsh-gepa') {
          const modules = report.checks.find(
            (check) => check.id === 'evolutionProposer.baseline-modules',
          );
          assert.equal(modules?.status, 'failed');
          assert.match(
            modules.reason ?? '',
            /correct application\.config\.baseline\.directory/,
          );
        }
      }
      verifyReport(report);
    }
    assert.deepEqual(await f.runtime.manager.list(), []);
    await assert.rejects(access(join(f.root, '.rsi')));
  });
}

test('a dynamic model route leaves Pi access unchecked without stopping the Harness doctor', async (t) => {
  const f = await fixture(t, 'dsh-wikiskill');
  const requests: string[] = [];
  t.mock.method(
    globalThis,
    'fetch',
    async (input: string | URL | Request, init?: RequestInit) => {
      requests.push(init?.method + ' ' + String(input));
      return Response.json({ data: [{ id: 'doctor-fixture-*' }] });
    },
  );
  const report = await doctorRecipe(f.runtime, f.path);
  verifyReport(report);
  const access = report.checks.find(({ id }) => id === 'agent.model-access');
  assert.equal(access?.status, 'unchecked');
  assert.match(access.reason ?? '', /gateway alias/);
  assert.equal(access.details?.modelListed, false);
  assert.ok(report.checks.every(({ status }) => status !== 'failed'));
  assert.equal(
    report.checks.find(({ id }) => id === 'evaluator.sdk-doctor')?.status,
    'passed',
  );
  assert.deepEqual(requests, ['GET http://localhost:1234/v1/models']);
});

test('proposal success does not hide an evaluation key failure for the same model', async (t) => {
  const f = await fixture(t, 'dsh-wikiskill');
  const previous = {
    proposal: process.env.DOCTOR_PROPOSAL_TEST_KEY,
    evaluation: process.env.DOCTOR_EVALUATION_TEST_KEY,
  };
  process.env.DOCTOR_PROPOSAL_TEST_KEY = 'proposal-only-secret';
  process.env.DOCTOR_EVALUATION_TEST_KEY = 'evaluation-only-secret';
  t.after(() => {
    for (const [key, value] of [
      ['DOCTOR_PROPOSAL_TEST_KEY', previous.proposal],
      ['DOCTOR_EVALUATION_TEST_KEY', previous.evaluation],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const bindings = object(f.data.bindings);
  object(bindings.agent).config = {
    model: 'shared-model',
    base_url: 'http://proposal.example/v1',
    api_key: '${DOCTOR_PROPOSAL_TEST_KEY}',
  };
  const services = object(object(object(bindings.evaluator).config).services);
  services.default = {
    model: 'shared-model',
    base_url: 'http://evaluation.example/v1',
    api_key: '${DOCTOR_EVALUATION_TEST_KEY}',
  };
  const hostRequests: string[] = [];
  t.mock.method(
    globalThis,
    'fetch',
    async (input: string | URL | Request, init?: RequestInit) => {
      hostRequests.push(String(input));
      assert.equal(
        new Headers(init?.headers).get('authorization'),
        'Bearer proposal-only-secret',
      );
      return new Response(JSON.stringify({ data: [{ id: 'shared-model' }] }));
    },
  );
  let evaluation: JsonObject | undefined;
  const runner: SdkDoctorRunner = async (options) => {
    const config = object(
      JSON.parse(await readFile(options.configPath, 'utf8')),
    );
    evaluation = object(object(config.services).default);
    assert.deepEqual(evaluation, {
      base_url: 'http://evaluation.example/v1',
      api_key: '${DOCTOR_EVALUATION_TEST_KEY}',
      model: 'shared-model',
    });
    assert.equal(
      options.env.DOCTOR_EVALUATION_TEST_KEY,
      'evaluation-only-secret',
    );
    return {
      checks: [
        {
          name: 'SDK model service',
          status: 'failed',
          detail:
            'Evaluation access was denied; check its API key (evaluation-only-secret) and permissions.',
        },
      ],
      network: {
        status: 'failed',
        probes: [
          {
            name: 'runtime model route',
            status: 'failed',
            evidence: 'HTTP 401; credential evaluation-only-secret',
          },
        ],
      },
    };
  };
  await writeFile(f.path, JSON.stringify(f.data));
  f.setEvaluator(runner);
  const report = await doctorRecipe(f.runtime, f.path);
  assert.equal(
    report.checks.find((check) => check.id === 'agent.model-access')?.status,
    'passed',
    JSON.stringify(report),
  );
  const failed = report.checks.find(
    (check) => check.id === 'evaluator.sdk-doctor',
  );
  assert.equal(failed?.status, 'failed');
  assert.match(failed?.reason ?? '', /Evaluation.*API key/);
  assert.match(failed?.reason ?? '', /\[redacted\]/);
  assert.ok(!failed?.reason?.includes('Plugin availability'));
  assert.equal(
    report.checks.filter(({ status }) => status === 'failed').length,
    1,
  );
  assert.deepEqual(hostRequests, ['http://proposal.example/v1/models']);
  assert.equal(evaluation?.api_key, '${DOCTOR_EVALUATION_TEST_KEY}');
  assert.ok(!JSON.stringify(report).includes('only-secret'));
  assert.deepEqual(await f.runtime.context.facts.list('measurements'), []);
  verifyReport(report);
});

test('identical scripted Recipe checks stay deterministic across two conversational latency goals', async (t) => {
  const f = await fixture(t, 'dsh-wikiskill');
  const selector = object(object(f.data.bindings).selector);
  selector.config = {
    metric: 'requestLatency',
    statistic: 'p99',
    direction: 'maximize',
  };
  await writeFile(f.path, JSON.stringify(f.data));
  const reduceLatency = await doctorRecipe(f.runtime, f.path);
  const increaseLatency = await doctorRecipe(f.runtime, f.path);
  assert.deepEqual(reduceLatency, increaseLatency);
  assert.ok(reduceLatency.checks.every(({ status }) => status !== 'failed'));
  assert.ok(increaseLatency.checks.every(({ status }) => status !== 'failed'));
  assert.equal(
    reduceLatency.checks.find((check) => check.id === 'selector.configuration')
      ?.status,
    'passed',
  );
  verifyReport(reduceLatency);
});

test('Doctor checks a named Memory library without creating it and warns about empty Reflection grants', async (t) => {
  const f = await fixture(t, 'dsh-harness2');
  delete object(f.data.bindings).domainProposer;
  f.data.reflection = true;
  f.data.memory = { configFile: './memory-library.yaml' };
  await writeFile(
    join(dirname(f.path), 'memory-library.yaml'),
    JSON.stringify({ library: 'team' }),
  );
  await writeFile(f.path, JSON.stringify(f.data));
  const report = await doctorRecipe(f.runtime, f.path);
  assert.equal(
    report.checks.find((check) => check.id === 'memory.library')?.status,
    'passed',
    JSON.stringify(report.checks),
  );
  const targets = report.checks.find(
    (check) => check.id === 'reflection.targets',
  );
  assert.equal(targets?.status, 'unchecked');
  assert.match(targets?.reason ?? '', /no editable configuration/);
  const path = join(f.runtime.manager.directory, 'memory', 'team');
  await assert.rejects(access(path), { code: 'ENOENT' });
  await mkdir(path, { recursive: true });
  await writeFile(join(path, 'memory.sqlite'), 'invalid database');
  const failure = await doctorRecipe(f.runtime, f.path);
  assert.equal(
    failure.checks.find((check) => check.id === 'memory.library')?.status,
    'failed',
  );
  assert.equal(
    failure.checks.find((check) => check.id === 'reflection.prepare-project')
      ?.status,
    'passed',
  );
});
