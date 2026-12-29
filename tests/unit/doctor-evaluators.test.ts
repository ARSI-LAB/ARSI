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

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdir,
  mkdtemp,
  realpath,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { RuntimeContext, type JsonObject } from '../../src/contracts/index.js';
import { FileArtifacts } from '../../src/runtime/storage/index.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { registerBuiltins } from '../../src/runtime/builtins.js';
import { Recipe } from '../../src/runtime/loaders/recipe.js';
import { createAgentbenchDoctor as defineAgentbenchDoctor } from '../../src/plugins/evaluator-agentbench/doctor.js';
import { createInferencebenchDoctor as defineInferencebenchDoctor } from '../../src/plugins/evaluator-inferencebench/doctor.js';
import { createOperatorbenchDoctor as defineOperatorbenchDoctor } from '../../src/plugins/evaluator-operatorbench/doctor.js';
import type { SdkDoctorRunner } from '../../src/plugins/shared/evaluator-adapter/doctor-sdk.js';
import { object } from '../../src/shared/json.js';
import type {
  DoctorContext,
  OperationDoctor,
} from '../../src/contracts/index.js';

import { runDoctorRules } from '../../src/runtime/doctor/rules.js';

function executeDoctor(doctor: OperationDoctor) {
  return async (context: DoctorContext) =>
    runDoctorRules(await doctor(context), context.signal);
}
const createAgentbenchDoctor = (run?: SdkDoctorRunner) =>
  executeDoctor(defineAgentbenchDoctor(run));
const createInferencebenchDoctor = (run?: SdkDoctorRunner) =>
  executeDoctor(defineInferencebenchDoctor(run));
const createOperatorbenchDoctor = (run?: SdkDoctorRunner) =>
  executeDoctor(defineOperatorbenchDoctor(run));

const nativeReport = () => ({
  checks: [
    {
      name: 'SDK prerequisites',
      status: 'passed',
      detail: 'SDK prerequisites are available.',
    },
  ],
  network: { status: 'passed', probes: [] },
});

async function fixture(t: test.TestContext) {
  const directory = await mkdtemp(
    join(await realpath(tmpdir()), 'rsi-doctor-sdk-'),
  );
  const networkConfigPath = join(directory, 'network.yaml');
  await writeFile(networkConfigPath, '{}\n');
  const previous = {
    network: process.env.EVALUATOR_NETWORK_CONFIG,
    key: process.env.DOCTOR_TEST_KEY,
  };
  process.env.EVALUATOR_NETWORK_CONFIG = networkConfigPath;
  process.env.DOCTOR_TEST_KEY = 'evaluator-fixture-key-never-print';
  const registry = new Registry();
  await registerBuiltins(registry);
  t.after(async () => {
    if (previous.network === undefined)
      delete process.env.EVALUATOR_NETWORK_CONFIG;
    else process.env.EVALUATOR_NETWORK_CONFIG = previous.network;
    if (previous.key === undefined) delete process.env.DOCTOR_TEST_KEY;
    else process.env.DOCTOR_TEST_KEY = previous.key;
    await registry.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  const recipe = await Recipe.fromJSON(
    {
      schemaVersion: 'rsi.recipe/v1',
      id: 'doctor-sdk-fixture',
      application: {
        plugin: 'application.harness',
        config: {
          target: {
            schema: resolve('examples/harness/dsh-harness2/target.yaml'),
          },
          baseline: {
            directory: resolve('examples/harness/dsh-harness2/baseline'),
          },
        },
      },
      policy: {
        id: 'policy.harness2',
        config: { dataset: { taskIds: ['fixture-task'] } },
      },
      bindings: {
        evaluator: { plugin: 'evaluator.agentbench', config: agentConfig() },
      },
    },
    registry,
    { sourcePath: join(directory, 'recipe.json') },
  );
  const context = (
    config: JsonObject,
    pluginId = 'evaluator.agentbench',
    overrides: Partial<DoctorContext> = {},
  ): DoctorContext => ({
    binding: {
      name: 'evaluator',
      pluginId,
      config,
      definition: registry.get(pluginId),
    },
    recipe,
    registry,
    directory,
    runtime: new RuntimeContext(),
    signal: new AbortController().signal,
    ...overrides,
  });
  return { directory, registry, recipe, context, networkConfigPath };
}

function agentConfig(): JsonObject {
  return {
    benchmark: 'workbuddy',
    evaluation: { solver: { name: 'dsh' } },
    services: {
      default: {
        model: 'evaluation-model',
        base_url: 'http://evaluation.example/v1',
        api_key: '${DOCTOR_TEST_KEY}',
      },
    },
    run: { sampling: { count: 1 }, offset: 3 },
  };
}

test('agentbench delegates effective task and service configuration to SDK doctor without host probes', async (t) => {
  const f = await fixture(t);
  t.mock.method(globalThis, 'fetch', () => {
    throw new Error('RSI must not probe evaluator services');
  });
  const ctx = f.context(agentConfig());
  let calls = 0;
  const runner: SdkDoctorRunner = async (options) => {
    calls++;
    assert.equal(options.signal.aborted, false);
    assert.equal(await readFile(options.networkConfigPath, 'utf8'), '{}\n');
    assert.equal(
      options.env.DOCTOR_TEST_KEY,
      'evaluator-fixture-key-never-print',
    );
    const config = object(
      JSON.parse(await readFile(options.configPath, 'utf8')),
    );
    const solver = object(object(config.evaluation).solver);
    assert.equal(solver.name, 'dsh');
    assert.equal(
      object(object(solver.config).resources).path,
      object(f.recipe.application.config.baseline).directory,
    );
    assert.deepEqual(object(config.run).unitIds, ['fixture-task']);
    assert.equal(object(config.run).maxUnits, undefined);
    assert.equal(object(config.run).sampling, undefined);
    assert.equal(object(config.run).offset, undefined);
    assert.ok(String(object(config.output).directory).startsWith(f.directory));
    assert.deepEqual(
      object(config.services).default,
      object(agentConfig().services).default,
    );
    return nativeReport();
  };
  const steps = await defineAgentbenchDoctor(runner)(ctx);
  assert.equal(calls, 0);
  await assert.rejects(
    readFile(join(ctx.directory, 'evaluator.json')),
    /ENOENT/,
  );
  const { checks } = await runDoctorRules(steps, ctx.signal);
  assert.equal(calls, 1);
  assert.equal(
    checks.find((check) => check.id === 'configuration')?.status,
    'passed',
  );
  assert.equal(
    checks.find((check) => check.id === 'sdk-doctor')?.status,
    'passed',
  );
  assert.equal(
    checks.find((check) => check.id === 'sdk.coverage')?.status,
    'passed',
  );
  assert.deepEqual(
    checks.find((check) => check.id === 'sdk-doctor')?.details,
    nativeReport(),
  );
  assert.equal(
    checks.find((check) => check.id === 'sdk.network')?.status,
    'passed',
  );
  assert.equal(
    checks.find((check) => check.id === 'model-access')?.status,
    'unchecked',
  );
  assert.equal(
    checks.find((check) => check.id === 'docker-disk-capacity')?.status,
    'unchecked',
  );
  assert.ok(
    !checks.some(
      (check) =>
        check.id === 'gateway-model-access' || check.id === 'docker-disk-space',
    ),
  );
});

test('SDK diagnostics stop at the first failure and retain unsupported scope on success', async (t) => {
  const f = await fixture(t);
  const ctx = f.context(agentConfig());
  const report = {
    checks: [
      {
        name: 'Model credentials',
        status: 'failed',
        detail: 'Evaluation service rejected its API key.',
      },
      {
        name: 'Disk capacity',
        status: 'not-checked',
        detail: 'SDK cannot locate the execution-node image store.',
      },
    ],
    network: {
      status: 'incomplete',
      probes: [
        {
          name: 'runtime model route',
          status: 'not-checked',
          evidence: 'remote node unavailable',
          observed: { route: 'runtime' },
        },
      ],
    },
  };
  const { checks } = await createAgentbenchDoctor(async () => report)(ctx);
  assert.deepEqual(
    checks.map(({ status }) => status),
    ['passed', 'failed', 'unchecked', 'unchecked', 'unchecked', 'unchecked'],
  );
  assert.deepEqual(
    checks.find((check) => check.id === 'sdk-doctor')?.details,
    report,
  );
  assert.match(
    checks.find((check) => check.id === 'sdk-doctor')?.reason ?? '',
    /rejected its API key/,
  );
  const success = await createAgentbenchDoctor(async ({ configPath }) => ({
    ...report,
    network: {
      ...report.network,
      retryCommand: `arsi-evaluator doctor '${configPath}'`,
      recommendedCommand: `arsi-evaluator doctor '${configPath}' --network mirrors.yaml`,
    },
    checks: report.checks.filter((check) => check.status !== 'failed'),
  }))(ctx);
  assert.equal(
    success.checks.find((check) => check.id === 'sdk.coverage')?.status,
    'unchecked',
  );
  assert.match(
    success.checks.find((check) => check.id === 'sdk.coverage')?.reason ?? '',
    /Disk capacity.*execution-node image store/,
  );
  const network = success.checks.find((check) => check.id === 'sdk.network');
  assert.equal(network?.status, 'unchecked');
  assert.deepEqual(network?.details, report.network);
  assert.deepEqual(
    success.checks.find((check) => check.id === 'sdk-doctor')?.details?.network,
    report.network,
  );
  assert.match(network?.reason ?? '', /arsi doctor/);
});

test('relative SDK network configuration follows the launch directory rather than probe storage', async (t) => {
  const f = await fixture(t);
  const directory = join(f.directory, 'probe');
  const ctx = f.context(agentConfig(), 'evaluator.agentbench', { directory });
  await mkdir(directory);
  const originalDirectory = process.cwd();
  const previousNetwork = process.env.EVALUATOR_NETWORK_CONFIG;
  let calls = 0;
  try {
    process.chdir(f.directory);
    process.env.EVALUATOR_NETWORK_CONFIG = 'network.yaml';
    const { checks } = await createAgentbenchDoctor(async (options) => {
      calls++;
      assert.equal(
        options.networkConfigPath,
        join(f.directory, 'network.yaml'),
      );
      assert.equal(options.configPath, join(ctx.directory, 'evaluator.json'));
      assert.equal(await readFile(options.networkConfigPath, 'utf8'), '{}\n');
      return nativeReport();
    })(ctx);
    assert.equal(calls, 1);
    assert.equal(
      checks.find((check) => check.id === 'sdk-doctor')?.status,
      'passed',
    );
  } finally {
    process.chdir(originalDirectory);
    if (previousNetwork === undefined)
      delete process.env.EVALUATOR_NETWORK_CONFIG;
    else process.env.EVALUATOR_NETWORK_CONFIG = previousNetwork;
  }
});

test('SDK transport errors fail delegation without inventing component readiness', async (t) => {
  const f = await fixture(t);
  const ctx = f.context(agentConfig());
  const { checks } = await createAgentbenchDoctor(async () => {
    throw new Error('SDK subprocess could not complete');
  })(ctx);
  assert.equal(
    checks.find((check) => check.id === 'sdk-doctor')?.status,
    'failed',
  );
  assert.ok(!checks.some((check) => check.id.startsWith('sdk.check-')));
});

test('invalid SDK reports fail instead of producing successful readiness', async (t) => {
  const f = await fixture(t);
  for (const report of [
    null,
    {},
    {
      checks: [{ name: 'broken', status: 'healthy', detail: 'invalid' }],
      network: { status: 'passed', probes: [] },
    },
    { checks: [], network: { status: 'healthy', probes: [] } },
    ...['failed', 'not-checked'].map((status) => ({
      checks: nativeReport().checks,
      network: {
        status: 'passed',
        probes: [
          {
            name: 'runtime model route',
            status,
            evidence: 'Runtime route was not established.',
          },
        ],
      },
    })),
  ]) {
    const ctx = f.context(agentConfig());
    const { checks } = await createAgentbenchDoctor(async () => report)(ctx);
    const delegated = checks.find((check) => check.id === 'sdk-doctor');
    assert.equal(delegated?.status, 'failed', JSON.stringify(checks));
    assert.equal(delegated?.details, undefined);
    assert.equal(
      checks.find((check) => check.id === 'sdk.coverage')?.status,
      'unchecked',
    );
    assert.equal(
      checks.find((check) => check.id === 'sdk.network')?.status,
      'unchecked',
    );
  }
});

test('cancelling evaluator doctor reaches the SDK boundary and propagates interruption', async (t) => {
  const f = await fixture(t);
  const controller = new AbortController();
  const ctx = f.context(agentConfig(), 'evaluator.agentbench', {
    signal: controller.signal,
  });
  let observed: AbortSignal | undefined;
  const task = createAgentbenchDoctor(async (options) => {
    observed = options.signal;
    return new Promise((_resolve, reject) => {
      options.signal.addEventListener(
        'abort',
        () => reject(options.signal.reason),
        { once: true },
      );
      controller.abort(new Error('Interrupted'));
    });
  })(ctx);
  await assert.rejects(async () => task, /Interrupted/);
  assert.equal(observed?.aborted, true);
});

test('agentbench rejects Application-owned solver and output overrides before SDK invocation', async (t) => {
  const f = await fixture(t);
  let calls = 0;
  const invalidConfigs: JsonObject[] = [
    {
      ...agentConfig(),
      benchmark: { name: 'workbuddy', solver: { name: 'other-solver' } },
    },
    {
      ...agentConfig(),
      benchmark: {
        name: 'workbuddy',
        solver: { name: 'dsh', config: { resources: { path: '/unowned' } } },
      },
    },
    { ...agentConfig(), output: { directory: '/unowned' } },
  ];
  for (const config of invalidConfigs) {
    const ctx = f.context(config);
    const { checks } = await createAgentbenchDoctor(async () => {
      calls++;
      return nativeReport();
    })(ctx);
    assert.equal(
      checks.find((check) => check.id === 'configuration')?.status,
      'failed',
    );
  }
  assert.equal(calls, 0);
});

test('inferencebench delegates SDK configuration while the future Application endpoint remains unchecked', async (t) => {
  const f = await fixture(t);
  const data = f.recipe.toJSON();
  data.application = {
    plugin: 'application.inference',
    config: {
      target: { schema: resolve('examples/harness/dsh-harness2/target.yaml') },
      baseline: { directory: f.directory },
      start: { argv: [process.execPath] },
      endpoint: { model: 'application-model' },
    },
  };
  const recipe = await Recipe.fromJSON(data, f.registry, {
    sourcePath: join(f.directory, 'recipe.json'),
  });
  const ctx = f.context({ benchmark: 'agentx' }, 'evaluator.inferencebench', {
    recipe,
  });
  let calls = 0;
  const { checks } = await createInferencebenchDoctor(async (options) => {
    calls++;
    const config = object(
      JSON.parse(await readFile(options.configPath, 'utf8')),
    );
    const service = object(object(config.target).service);
    assert.equal(service.model, 'application-model');
    assert.equal(service.base_url, 'http://127.0.0.1:1');
    return nativeReport();
  })(ctx);
  assert.equal(calls, 1);
  assert.equal(
    checks.find((check) => check.id === 'inference-endpoint')?.status,
    'unchecked',
  );
});

test('inferencebench rejects service fields owned by its Application before SDK invocation', async (t) => {
  const f = await fixture(t);
  const data = f.recipe.toJSON();
  data.application = {
    plugin: 'application.inference',
    config: {
      target: { schema: resolve('examples/harness/dsh-harness2/target.yaml') },
      baseline: { directory: f.directory },
      start: { argv: [process.execPath] },
      endpoint: { model: 'fixture' },
    },
  };
  const recipe = await Recipe.fromJSON(data, f.registry, {
    sourcePath: join(f.directory, 'recipe.json'),
  });
  let calls = 0;
  const invalidServices: JsonObject[] = [
    { alternate: {} },
    { default: { model: 'external' } },
  ];
  for (const services of invalidServices) {
    const ctx = f.context(
      { benchmark: 'agentx', services },
      'evaluator.inferencebench',
      { recipe },
    );
    const { checks } = await createInferencebenchDoctor(async () => {
      calls++;
      return nativeReport();
    })(ctx);
    assert.equal(
      checks.find((check) => check.id === 'configuration')?.status,
      'failed',
    );
  }
  assert.equal(calls, 0);
});

test('operatorbench delegates first-case SDK assessment configuration and rejects invalid task identities', async (t) => {
  const f = await fixture(t);
  const source = resolve(
    'examples/artifacts/kernel/transpose-copy-triton/task',
  );
  for (const name of ['task.json', 'problem.py', 'test.py', 'replay.py'])
    await writeFile(
      join(f.directory, name),
      await readFile(join(source, name)),
    );
  const config = { task: { directory: f.directory }, benchmark: 'kernel' };
  const positive = f.context(config, 'evaluator.operatorbench');
  let calls = 0;
  const positiveResult = await createOperatorbenchDoctor(async (options) => {
    calls++;
    const prepared = object(
      JSON.parse(await readFile(options.configPath, 'utf8')),
    );
    assert.equal(object(prepared.benchmark).name, 'kernel');
    assert.equal(
      object(object(prepared.benchmark).config).operation,
      'evaluate',
    );
    const selected = object(prepared.run).unitIds;
    assert.ok(Array.isArray(selected));
    assert.equal(selected.length, 1);
    assert.ok(
      String(object(object(prepared.benchmark).config).manifest).startsWith(
        f.directory,
      ),
    );
    return nativeReport();
  })(positive);
  assert.equal(calls, 1);
  assert.equal(
    positiveResult.checks.find((check) => check.id === 'sdk-doctor')?.status,
    'passed',
  );
  const path = join(f.directory, 'task.json');
  const definition = object(JSON.parse(await readFile(path, 'utf8')));
  assert.ok(Array.isArray(definition.cases));
  delete definition.replay;
  await writeFile(path, JSON.stringify(definition));
  const replayRequired = f.context(
    { ...config, task: { ...config.task, requireReplay: true } },
    'evaluator.operatorbench',
  );
  const checkReplay = createOperatorbenchDoctor(async () => nativeReport());
  const missing = await checkReplay(replayRequired);
  assert.equal(missing.checks[0]!.status, 'failed');
  assert.match(missing.checks[0]!.reason ?? '', /task\.replay/);
  const standalone = await checkReplay(positive);
  assert.equal(standalone.checks[0]!.status, 'passed');
  definition.cases.push(definition.cases[0]);
  await writeFile(path, JSON.stringify(definition));
  const broken = f.context(config, 'evaluator.operatorbench');
  const brokenResult = await createOperatorbenchDoctor(async () => {
    calls++;
    return nativeReport();
  })(broken);
  assert.equal(
    brokenResult.checks.find((check) => check.id === 'configuration')?.status,
    'failed',
  );
  assert.equal(calls, 1);
});

for (const root of ['project', 'source']) {
  test(
    'doctor binds ' + root + ' artifacts using the same roots as execution',
    async (t) => {
      const f = await fixture(t);
      const artifacts = new FileArtifacts(join(f.directory, 'store'));
      const files =
        root === 'project'
          ? ['source/main.js', 'resources/instructions.md']
          : ['main.js'];
      const artifactRef = await artifacts.putJson({
        kind: 'file-tree',
        files: files.map((path) => ({ path, base64: 'YQ==', mode: 420 })),
      });
      const declaration = f.recipe.toJSON();
      const app = object(object(declaration.application).config);
      app.root = root;
      app.baseline = { artifactRef };
      app.harness = 'dsh';
      const recipe = await Recipe.fromJSON(declaration, f.registry, {
        sourcePath: f.recipe.sourcePath,
      });
      const ctx = f.context(agentConfig(), 'evaluator.agentbench', {
        recipe,
        runtime: new RuntimeContext().extend({ artifacts }),
      });
      const steps = await defineAgentbenchDoctor(async () => nativeReport())(
        ctx,
      );
      await runDoctorRules(steps, ctx.signal);
      const config = object(
        JSON.parse(
          await readFile(join(ctx.directory, 'evaluator.json'), 'utf8'),
        ),
      );
      const options = object(object(object(config.evaluation).solver).config);
      const base = join(ctx.directory, 'baseline');
      assert.equal(
        object(options.runtime).path,
        root === 'project' ? join(base, 'source') : base,
      );
      assert.deepEqual(
        options.resources,
        root === 'project' ? { path: join(base, 'resources') } : undefined,
      );
    },
  );
}

test('a full Greedy Recipe preflights the same ordered unit IDs as execution', async (t) => {
  const f = await fixture(t);
  const unitIds = ['test:2', 'test:0'];
  const cfg = { ...agentConfig(), run: { maxUnits: 1, offset: 4 } };
  const data = f.recipe.toJSON();
  const recipe = await Recipe.fromJSON(
    {
      schemaVersion: data.schemaVersion,
      id: data.id,
      application: data.application,
      policy: {
        id: 'policy.greedy',
        config: { goal: 'Improve', maxRounds: 1, unitIds },
      },
      memory: false,
      reflection: false,
      bindings: { evaluator: { plugin: 'evaluator.agentbench', config: cfg } },
    },
    f.registry,
  );
  const ctx = f.context(cfg, 'evaluator.agentbench', { recipe });
  let run: unknown;
  await createAgentbenchDoctor(async (options) => {
    run = object(JSON.parse(await readFile(options.configPath, 'utf8'))).run;
    return nativeReport();
  })(ctx);
  assert.deepEqual(run, { unitIds });
});
