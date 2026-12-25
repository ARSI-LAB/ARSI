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
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootstrap, loadConfig } from 'arsi-evaluator';
import { RuntimeContext, type JsonObject } from '../../src/contracts/index.js';
import type { AgentbenchConfig } from '../../src/plugins/evaluator-agentbench/schema.js';
import type { EvaluatorConfig } from '../../src/plugins/evaluator-inferencebench/schema.js';
import { object } from '../../src/shared/json.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { Binding } from '../../src/runtime/loaders/binding.js';
import { agentbenchDefinition } from '../../src/plugins/evaluator-agentbench/index.js';
import { inferencebenchDefinition } from '../../src/plugins/evaluator-inferencebench/index.js';
import { createAgentbench } from '../../src/plugins/evaluator-agentbench/service.js';
import { createInferencebench } from '../../src/plugins/evaluator-inferencebench/service.js';
import { captureEvaluatorConfiguration } from '../fixtures/evaluator-configuration.js';

async function temporaryDirectory(t: TestContext): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'rsi-evaluator-config-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function agentbenchConfiguration(
  config: AgentbenchConfig,
  input: { taskIds: string[] },
  execution: JsonObject,
  directory: string,
): Promise<JsonObject> {
  return captureEvaluatorConfiguration(
    await createAgentbench(config, new RuntimeContext()),
    { candidateRef: 'candidate', ...input },
    execution,
    directory,
  );
}

async function inferencebenchConfiguration(
  config: EvaluatorConfig,
  execution: JsonObject,
  directory: string,
  concurrency?: number,
): Promise<JsonObject> {
  return captureEvaluatorConfiguration(
    await createInferencebench(config, new RuntimeContext()),
    {
      candidateRef: 'candidate',
      ...(concurrency === undefined ? {} : { concurrency }),
    },
    execution,
    directory,
  );
}

test('Evaluator plugins persist SDK-normalized settings without mutating the input or injecting defaults', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'rsi-evaluator-passthrough-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const common = {
    hardware: 'gpu',
    scheduler: { name: 'local' },
    store: 'local',
    reporter: 'markdown',
    metrics: [
      'duration',
      { name: 'usage', config: { custom: { enabled: true } } },
    ],
    run: { timeoutSeconds: 12000 },
  } satisfies Omit<EvaluatorConfig, 'services' | 'benchmark'>;
  const options = { contextWindow: 8192, retry: { maxAttempts: 2 } };
  for (const { kind, config } of [
    {
      kind: 'agentbench' as const,
      config: {
        ...common,
        benchmark: 'gsm8k',
        evaluation: { solver: { name: 'codex' } },
        services: {
          default: {
            ...options,
            model: 'template',
            base_url: 'https://template.invalid',
          },
        },
      },
    },
    {
      kind: 'inferencebench' as const,
      config: {
        ...common,
        benchmark: 'agentx',
        evaluation: { target: { service: options } },
      },
    },
  ]) {
    const before = structuredClone(config);
    const execution = {
      directory: '/candidate',
      baseUrl: 'http://127.0.0.1:8000/v1',
      model: 'candidate',
    };
    const native =
      kind === 'agentbench'
        ? await captureEvaluatorConfiguration(
            await createAgentbench(config, new RuntimeContext()),
            { candidateRef: 'candidate', taskIds: ['task/a'] },
            execution,
            join(directory, kind),
          )
        : await captureEvaluatorConfiguration(
            await createInferencebench(config, new RuntimeContext()),
            { candidateRef: 'candidate' },
            execution,
            join(directory, kind),
          );
    assert.equal(native.hardware, 'gpu');
    assert.equal(object(native.benchmark).name, config.benchmark);
    assert.deepEqual(native.scheduler, { name: 'local', config: {} });
    assert.deepEqual(native.store, { name: 'local', config: {} });
    assert.deepEqual(native.reporter, { name: 'markdown', config: {} });
    assert.deepEqual(native.metrics, [
      { name: 'duration', config: {} },
      { name: 'usage', config: { custom: { enabled: true } } },
    ]);
    assert.equal(native.environment, undefined);
    assert.equal(object(native.run).timeoutSeconds, 12000);

    const service =
      kind === 'agentbench'
        ? object(object(native.services).default)
        : object(object(object(native.evaluation).target).service);
    assert.equal(service.contextWindow, 8192);
    assert.deepEqual(service.retry, { maxAttempts: 2 });
    assert.deepEqual(config, before);
  }
});

test('Evaluator plugins check native configuration before charging or invoking the SDK', async (t) => {
  const registry = new Registry();
  t.after(() => registry.dispose());
  const directory = await mkdtemp(join(tmpdir(), 'rsi-evaluator-validation-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let sdkCalls = 0,
    charges = 0,
    acquired = 0,
    released = 0;
  const runner = async (): Promise<unknown> => {
    sdkCalls++;
    throw new Error('Unexpected SDK invocation');
  };
  registry.registerOperation({
    ...agentbenchDefinition,
    create: (config: AgentbenchConfig, context) =>
      createAgentbench(config, context, runner),
  });
  registry.registerOperation({
    ...inferencebenchDefinition,
    create: (config: EvaluatorConfig, context) =>
      createInferencebench(config, context, runner),
  });
  const context = new RuntimeContext().extend({
    directory,
    signal: new AbortController().signal,
    charge: async () => {
      charges++;
      throw new Error('Invalid configuration reached evaluation budget');
    },
    withInstance: async (_candidate, _capability, use) => {
      acquired++;
      try {
        return await use({
          directory,
          baseUrl: 'http://127.0.0.1:8000/v1',
          model: 'candidate',
        });
      } finally {
        released++;
      }
    },
  });
  for (const definition of [agentbenchDefinition, inferencebenchDefinition]) {
    const service: JsonObject =
      definition === agentbenchDefinition
        ? { model: 'test', base_url: 'http://localhost' }
        : {};
    const config: JsonObject = {
      hardware: 'gpu',
      ...(definition === agentbenchDefinition
        ? {
            services: { default: service },
            evaluation: { solver: { name: 'codex' } },
          }
        : { evaluation: { target: { service } } }),
      benchmark:
        definition === agentbenchDefinition ? 'terminalbench' : 'agentx',
    };
    const bind = (value: JsonObject) =>
      Binding.resolve({
        name: 'evaluator',
        required: definition.contract,
        registry,
        override: {
          declaration: { plugin: definition.id, config: value },
          directory: '/recipe',
        },
      });
    const binding = bind(config);
    assert.deepEqual(binding.config, config);
    const operation = await binding.definition.create(binding.config, context);
    await operation.dispose();
    const literal = {
      ...config,
      services: { default: { ...service, api_key: 'fixture-secret' } },
    };
    const invalidConfigs: JsonObject[] = [
      literal,
      { ...config, unexpected: true },
      {
        ...config,
        services: {
          default: {
            ...service,
            maxTokens: 0,
          },
        },
      },
      { ...config, scheduler: { concurrency: 2, config: { concurrency: 3 } } },
      { ...config, output: { directory: '/caller-output' } },
    ];
    if (definition === agentbenchDefinition) {
      invalidConfigs.push(
        {
          ...config,
          benchmark: { name: 'terminalbench', solver: 'simpleagent' },
        },
        {
          ...config,
          benchmark: {
            name: 'terminalbench',
            solver: { config: { path: '/caller-bundle' } },
          },
        },
      );
    } else {
      invalidConfigs.push(
        { ...config, benchmark: 'gsm8k' },
        { ...config, environment: 'docker' },
      );
    }
    for (const invalid of invalidConfigs) {
      // Runtime owns the generic object boundary; the evaluator owns SDK rules.
      const invalidBinding = binding.withConfig(bind(invalid).config);
      await assert.rejects(async () => {
        const invalidOperation = await invalidBinding.definition.create(
          invalidBinding.config,
          context,
        );
        try {
          await invalidOperation.execute(
            {
              candidateRef: 'candidate',
              ...(definition === agentbenchDefinition
                ? { taskIds: ['task/a'] }
                : {}),
            },
            context,
          );
        } finally {
          await invalidOperation.dispose();
        }
      }, /target.service|belongs in target|scheduler.*profile|evaluation.concurrency|supplied by the Application|configuration|services.default.maxTokens|services.default.model|duplicates|api_key|owned by RSI|benchmark contains unknown field solver|requires benchmark.name=agentx or aisbench|requires local execution/);
    }
  }
  assert.equal(sdkCalls, 0);
  assert.equal(charges, 0);
  assert.equal(acquired, released);
  await assert.rejects(readFile(join(directory, 'evaluator.json')), {
    code: 'ENOENT',
  });
});

test('inferencebench passes AgentX limits through and the SDK enforces them', async (t) => {
  const directory = await temporaryDirectory(t);
  const networkConfigPath = join(directory, 'network.yaml');
  await writeFile(networkConfigPath, '{}\n');
  const callDirectory = join(directory, 'limits');
  await inferencebenchConfiguration(
    {
      benchmark: 'agentx',
      evaluation: { target: { service: { maxTokens: 32 } } },
      hardware: 'gpu',
    },
    {
      model: 'candidate',
      baseUrl: 'http://localhost/v1',
      credentialRef: 'TEST_KEY',
    },
    callDirectory,
  );
  const loaded = await loadConfig(
    join(callDirectory, 'evaluator.json'),
    {},
    { TEST_KEY: 'fixture-key', EVALUATOR_CACHE_DIR: join(directory, 'cache') },
    { networkConfigPath },
  );
  await assert.rejects(async () => {
    const components = await bootstrap(loaded, callDirectory);
    await components.dispose();
  }, /maxTokens/);
  await assert.rejects(
    inferencebenchConfiguration(
      { benchmark: 'agentx', scheduler: { concurrency: 2 } },
      { model: 'candidate', baseUrl: 'http://localhost/v1' },
      callDirectory,
    ),
    /evaluation.concurrency/,
  );
});

test('agentbench binds the exact task set while preserving SDK configuration and caller input', async (t) => {
  const directory = await temporaryDirectory(t);
  const config: AgentbenchConfig = {
    services: { default: { model: 'test', base_url: 'http://localhost' } },
    benchmark: {
      name: 'terminalbench',

      config: { custom: { nested: true } },
    },
    evaluation: { solver: { name: 'codex' } },
    run: { maxUnits: 1, offset: 5, sampling: { strategy: 'random', seed: 42 } },
  };
  const before = structuredClone(config);
  const native = await agentbenchConfiguration(
    config,
    { taskIds: ['task/b', 'task/a'] },
    { directory: '/bundle' },
    directory,
  );
  assert.deepEqual(native.run, {
    unitIds: ['task/b', 'task/a'],
  });
  assert.deepEqual(object(native.benchmark).config, {
    custom: { nested: true },
  });
  assert.deepEqual(object(native.evaluation).solver, {
    name: 'codex',
    config: {},
  });
  assert.deepEqual(native.output, { directory: join(directory, 'sdk') });
  assert.deepEqual(config, before);
});

test('inferencebench rejects unknown benchmarks before invoking the SDK', async (t) => {
  const directory = await temporaryDirectory(t);
  await assert.rejects(
    () =>
      inferencebenchConfiguration(
        {
          benchmark: { name: 'vllm-serving' },
        },
        { baseUrl: 'http://localhost', model: 'test' },
        directory,
      ),
    /requires benchmark.name=agentx or aisbench/,
  );
});

test('inferencebench resolves the bundled AISBench SSH profile with the owned endpoint', async (t) => {
  const directory = await temporaryDirectory(t);
  const load = {
    tokenizer: '/model',
    ssh: { host: 'benchmark.internal', user: 'benchmark' },
    aisbench: {
      pythonExecutable: '/opt/aisbench/bin/python',
      aisbenchWorkPath: '/opt/aisbench',
      version: '1.0.0',
      workRoot: '/tmp/aisbench',
    },
  };
  const config: EvaluatorConfig = {
    benchmark: { name: 'aisbench' },
    evaluation: {
      target: { load },
      workload: { type: 'synthetic-text', inputTokens: 512 },
      concurrency: [4],
    },
  };
  const native = await inferencebenchConfiguration(
    config,
    {
      baseUrl: 'http://ascend.internal:8000/v1',
      model: 'served-model',
      credentialRef: 'VLLM_API_KEY',
    },
    directory,
    8,
  );
  assert.deepEqual(object(native.evaluation).concurrency, [8]);
  assert.deepEqual(object(config.evaluation).concurrency, [4]);
  assert.deepEqual(object(object(native.evaluation).target).load, load);
  assert.deepEqual(object(object(native.evaluation).target).service, {
    model: 'served-model',
    base_url: 'http://ascend.internal:8000/v1',
    api_key: '${VLLM_API_KEY}',
  });
  assert.equal(native.scheduler, undefined);
  const networkConfigPath = join(directory, 'network.yaml');
  await writeFile(networkConfigPath, '{}\n');
  const resolved = await loadConfig(
    join(directory, 'evaluator.json'),
    {},
    { VLLM_API_KEY: 'EMPTY', EVALUATOR_CACHE_DIR: join(directory, 'cache') },
    { networkConfigPath },
  );
  assert.equal(resolved.experiment.benchmark.name, 'aisbench');
  assert.equal(resolved.experiment.components.driver!.name, 'aisbench-ssh');
  assert.equal(resolved.experiment.components.driver!.service, 'default');
  assert.equal(resolved.experiment.services.default!.api, 'openai-completions');
  assert.equal(resolved.experiment.scheduler.name, 'local');
  assert.equal(resolved.experiment.scheduler.config.concurrency, 1);
});

test('agentbench forwards only explicitly configured service output limits', async (t) => {
  const directory = await temporaryDirectory(t);
  const config: AgentbenchConfig = {
    services: {
      default: { model: 'test', base_url: 'http://localhost' },
      custom: { model: 'test', base_url: 'http://localhost', maxTokens: 32768 },
    },
    benchmark: { name: 'terminalbench', version: '4.0' },
    evaluation: { solver: { name: 'codex' } },
  };
  const before = structuredClone(config);
  const native = await agentbenchConfiguration(
    config,
    { taskIds: ['task/a'] },
    { directory: '/bundle' },
    directory,
  );
  const services = object(native.services);
  assert.equal(Object.hasOwn(object(services.default), 'maxTokens'), false);
  assert.equal(object(services.custom).maxTokens, 32768);
  assert.deepEqual(config, before);
});

test('inferencebench leaves benchmark-controlled output limits unset', async (t) => {
  const directory = await temporaryDirectory(t);
  const native = await inferencebenchConfiguration(
    {
      benchmark: 'agentx',
    },
    { baseUrl: 'http://localhost', model: 'test' },
    directory,
  );
  assert.equal(
    object(object(object(native.evaluation).target).service).maxTokens,
    undefined,
  );
});

test('inferencebench preserves target settings and rejects candidate fields owned by the Application', async (t) => {
  const directory = await temporaryDirectory(t);
  const service = { retry: { maxAttempts: 2 } };
  const config = { benchmark: 'agentx', evaluation: { target: { service } } };
  const before = structuredClone(config);
  const execution = {
    model: 'served',
    baseUrl: 'http://localhost',
    credentialRef: 'CANDIDATE_KEY',
  };
  const native = await inferencebenchConfiguration(
    config,
    execution,
    directory,
  );
  assert.deepEqual(object(object(native.evaluation).target).service, {
    ...service,
    model: 'served',
    base_url: 'http://localhost',
    api_key: '${CANDIDATE_KEY}',
  });
  assert.deepEqual(config, before);
  for (const field of ['model', 'base_url', 'api_key']) {
    await assert.rejects(
      inferencebenchConfiguration(
        {
          ...config,
          evaluation: { target: { service: { [field]: 'from-recipe' } } },
        },
        execution,
        directory,
      ),
      { message: `target.service.${field} is supplied by the Application` },
    );
  }
});

test('Evaluator loads bound agent configuration through its public SDK', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'rsi-sdk-config-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const native = await agentbenchConfiguration(
    {
      hardware: 'gpu',
      services: {
        default: {
          model: 'test',
          base_url: 'https://model.invalid',
          api_key: '${TEST_KEY}',
        },
      },
      benchmark: 'gsm8k',
      scheduler: { concurrency: 3 },
      evaluation: { solver: { name: 'codex' }, includeTaskAnswer: true },
    },
    { taskIds: ['task/a'] },
    { directory: join(directory, 'bundle') },
    directory,
  );
  const path = join(directory, 'evaluator.json');
  const networkConfigPath = join(directory, 'network.yaml');
  await writeFile(networkConfigPath, '{}\n');
  await writeFile(path, JSON.stringify(native));
  const loaded = await loadConfig(
    path,
    {},
    { TEST_KEY: 'fixture-key', EVALUATOR_CACHE_DIR: join(directory, 'cache') },
    { networkConfigPath },
  );
  assert.deepEqual(loaded.experiment.run.unitIds, ['task/a']);
  assert.equal(loaded.experiment.protocolOptions?.includeTaskAnswer, true);
  assert.equal(loaded.experiment.components.solver!.name, 'codex');
  assert.equal(
    loaded.experiment.components.solver!.config.resources,
    undefined,
  );
  assert.equal(loaded.experiment.output.directory, join(directory, 'sdk'));
  assert.equal(loaded.experiment.scheduler.config.concurrency, 3);
});

test('agentbench leaves preparation settings and defaults to the SDK', async (t) => {
  const directory = await temporaryDirectory(t);
  const cases: JsonObject[] = [
    { scheduler: { name: 'local', concurrency: 5 } },
    { scheduler: { name: 'local', config: { concurrency: 5 } } },
    { scheduler: 'local' },
    {},
    {
      scheduler: { name: 'local', concurrency: 5 },
      run: { preparation: { mode: 'pipeline' } },
    },
    {
      scheduler: { name: 'local', concurrency: 5 },
      run: { preparation: { concurrency: 2 } },
    },
    {
      scheduler: { name: 'local', concurrency: 5 },
      run: { preparation: { mode: 'pipeline', concurrency: 2, lookahead: 4 } },
    },
    {
      scheduler: { name: 'local', concurrency: 5 },
      run: { preparation: { mode: 'batch' } },
    },
    { scheduler: { name: 'ray', config: { concurrency: 5 } } },
  ];
  const expected = [
    undefined,
    undefined,
    undefined,
    undefined,
    { mode: 'pipeline' },
    { concurrency: 2 },
    { mode: 'pipeline', concurrency: 2, lookahead: 4 },
    { mode: 'batch' },
    undefined,
  ];
  for (const [index, settings] of cases.entries()) {
    const config: AgentbenchConfig = {
      services: { default: { model: 'test', base_url: 'http://localhost' } },
      benchmark: { name: 'terminalbench', version: '4.0' },
      evaluation: { solver: { name: 'codex' } },
      ...settings,
    };
    const before = structuredClone(config);
    const native = await agentbenchConfiguration(
      config,
      { taskIds: ['task/a'] },
      { directory: '/bundle' },
      join(directory, String(index)),
    );
    assert.deepEqual(object(native.run).preparation, expected[index]);
    assert.deepEqual(config, before, 'input configuration remains unchanged');
  }
});
