import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from 'arsi-evaluator';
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
  const workload = (name: string) =>
    name === 'agentx' ? { type: 'time-window' } : { type: 'synthetic-text' };
  const benchmark = (
    typeof config.benchmark === 'string'
      ? {
          ...config,
          benchmark: {
            name: config.benchmark,
            workload: workload(config.benchmark),
          },
        }
      : typeof config.benchmark === 'object' &&
          config.benchmark !== null &&
          !Array.isArray(config.benchmark) &&
          config.benchmark.workload === undefined
        ? {
            ...config,
            benchmark: {
              ...config.benchmark,
              workload: workload(config.benchmark.name),
            },
          }
        : config
  ) as EvaluatorConfig;
  return captureEvaluatorConfiguration(
    await createInferencebench(benchmark, new RuntimeContext()),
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
        scheduler: { name: 'local' },
        benchmark: 'gsm8k',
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
        benchmark: {
          name: 'agentx',
          workload: { type: 'time-window' },
        },
        target: { service: options },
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
    assert.equal(
      object(native.benchmark).name,
      typeof config.benchmark === 'string'
        ? config.benchmark
        : object(config.benchmark).name,
    );
    assert.deepEqual(
      native.scheduler,
      kind === 'agentbench' ? { name: 'local', config: {} } : undefined,
    );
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
        : object(object(native.target).service);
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
        ? { services: { default: service } }
        : { target: { service } }),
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
    const invalidConfigs: JsonObject[] = [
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
      {
        ...config,
        services: {
          default: {
            ...service,
            api_key: 'fixture-secret',
          },
        },
      },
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
        { ...config, environment: 'local' },
        {
          ...config,
          benchmark: {
            name: 'agentx',
            config: {
              workload: { type: 'time-window' },
              concurrency: [1],
              profiling: { preset: 'compute' },
            },
          },
        },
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
      }, /target.service|belongs in target|scheduler|supplied by the Application|configuration|services.default.maxTokens|duplicates|api_key|owned by RSI|must be agentbundle|requires benchmark.name=agentx or aisbench|has moved to|migrate the recipe/);
    }
  }
  assert.equal(sdkCalls, 0);
  assert.equal(charges, 0);
  assert.equal(acquired, released);
  await assert.rejects(readFile(join(directory, 'evaluator.json')), {
    code: 'ENOENT',
  });
});

test('inferencebench rejects AgentX-owned controls before invoking the SDK', async (t) => {
  const directory = await temporaryDirectory(t);
  await assert.rejects(
    inferencebenchConfiguration(
      {
        benchmark: 'agentx',
        target: { service: { maxTokens: 32 } },
        hardware: 'gpu',
      },
      {
        model: 'candidate',
        baseUrl: 'http://localhost/v1',
        credentialRef: 'TEST_KEY',
      },
      directory,
    ),
    /maxTokens/,
  );
  await assert.rejects(
    inferencebenchConfiguration(
      { benchmark: 'agentx', scheduler: { concurrency: 2 } },
      { model: 'candidate', baseUrl: 'http://localhost/v1' },
      directory,
    ),
    /scheduler has moved to the measurement input concurrency/,
  );
});

test('agentbench binds the exact task set while preserving SDK configuration and caller input', async (t) => {
  const directory = await temporaryDirectory(t);
  const config: AgentbenchConfig = {
    services: { default: { model: 'test', base_url: 'http://localhost' } },
    benchmark: {
      name: 'terminalbench',
      solver: 'agentbundle',
      config: { custom: { nested: true } },
    },
    run: { maxTasks: 1, offset: 5, sampling: { strategy: 'random', seed: 42 } },
  };
  const before = structuredClone(config);
  const native = await agentbenchConfiguration(
    config,
    { taskIds: ['task/b', 'task/a'] },
    { directory: '/bundle' },
    directory,
  );
  assert.deepEqual(native.run, {
    maxTasks: null,
    taskIds: ['task/b', 'task/a'],
  });
  assert.deepEqual(object(native.benchmark).config, {
    custom: { nested: true },
  });
  assert.deepEqual(object(native.benchmark).solver, {
    name: 'agentbundle',
    config: { path: '/bundle' },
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
    target: { load },
    benchmark: {
      name: 'aisbench',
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
  assert.deepEqual(object(native.benchmark).concurrency, [8]);
  assert.deepEqual(object(config.benchmark).concurrency, [4]);
  assert.deepEqual(object(native.target).load, load);
  assert.deepEqual(object(native.target).service, {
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
  assert.equal(resolved.experiment.benchmark.name, 'aisbench-native');
  assert.equal(resolved.experiment.solver.name, 'aisbench-ssh');
  assert.equal(resolved.experiment.solver.service, 'default');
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
  assert.equal(object(object(native.target).service).maxTokens, undefined);
});

test('inferencebench preserves target settings and rejects candidate fields owned by the Application', async (t) => {
  const directory = await temporaryDirectory(t);
  const service = { retry: { maxAttempts: 2 } };
  const config = { benchmark: 'agentx', target: { service } };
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
  assert.deepEqual(object(native.target).service, {
    ...service,
    model: 'served',
    base_url: 'http://localhost',
    api_key: '${CANDIDATE_KEY}',
  });
  assert.deepEqual(config, before);
  for (const field of ['model', 'base_url', 'api_key']) {
    await assert.rejects(
      inferencebenchConfiguration(
        { ...config, target: { service: { [field]: 'from-recipe' } } },
        execution,
        directory,
      ),
      { message: `target.service.${field} is supplied by the Application` },
    );
  }
});

test('inferencebench rejects legacy evaluator configuration with migration paths', async (t) => {
  const directory = await temporaryDirectory(t);
  const execution = {
    model: 'candidate',
    baseUrl: 'http://127.0.0.1:8000/v1',
    credentialRef: 'CANDIDATE_KEY',
  };
  const legacy: JsonObject[] = [
    {
      benchmark: 'agentx',
      services: { default: { retry: { maxAttempts: 2 } } },
    },
    { benchmark: 'agentx', environment: 'local' },
    {
      benchmark: 'agentx',
      scheduler: { name: 'local', concurrency: 1 },
    },
    {
      benchmark: {
        name: 'aisbench',
        config: {
          workload: {
            dataset: 'gsm8k',
            inputLength: 1024,
            outputLength: 1024,
          },
        },
      },
    },
    {
      benchmark: {
        name: 'aisbench',
        solver: {
          config: {
            tokenizerPath: '/model',
            remote: { ssh: { host: 'loadgen.internal' } },
          },
        },
      },
    },
    {
      benchmark: {
        name: 'agentx',
        solver: { config: { telemetry: { msprof: { deviceIds: [0] } } } },
      },
    },
  ];
  for (const config of legacy) {
    await assert.rejects(
      inferencebenchConfiguration(
        config as EvaluatorConfig,
        execution,
        directory,
      ),
      /has moved to|migrate the recipe/,
    );
  }
});

test('inferencebench rejects benchmark-owned solver selection', async (t) => {
  const directory = await temporaryDirectory(t);
  await assert.rejects(
    inferencebenchConfiguration(
      {
        benchmark: {
          name: 'aisbench',
          solver: { name: 'aisbench-ssh' },
        },
      },
      {
        model: 'candidate',
        baseUrl: 'http://127.0.0.1:8000/v1',
        credentialRef: 'CANDIDATE_KEY',
      },
      directory,
    ),
    /benchmark\.solver has moved to the workload and target; migrate the recipe/,
  );
});

test('inferencebench passes the shared benchmark contract and native plugin config unchanged', async (t) => {
  const directory = await temporaryDirectory(t);
  const native = await inferencebenchConfiguration(
    {
      hardware: 'npu',
      target: {
        service: {
          devices: [0, 1],
        },
      },
      benchmark: {
        name: 'aisbench',
        workload: {
          type: 'synthetic-text',
          inputTokens: 1024,
          outputTokens: 128,
          requests: 32,
        },
        concurrency: [8],
        collect: 'all',
        profiling: { preset: 'timeline', exportTimeoutSeconds: 600 },
        config: {
          generationParams: { temperature: 0 },
          hfToken: '${HF_TOKEN}',
        },
      },
    },
    {
      model: 'candidate',
      baseUrl: 'http://127.0.0.1:8000/v1',
      credentialRef: 'CANDIDATE_KEY',
    },
    directory,
    8,
  );

  const benchmark = object(native.benchmark);
  assert.deepEqual(benchmark.workload, {
    type: 'synthetic-text',
    inputTokens: 1024,
    outputTokens: 128,
    requests: 32,
  });
  assert.deepEqual(benchmark.concurrency, [8]);
  assert.equal(benchmark.collect, 'all');
  assert.deepEqual(benchmark.profiling, {
    preset: 'timeline',
    exportTimeoutSeconds: 600,
  });
  assert.deepEqual(benchmark.config, {
    generationParams: { temperature: 0 },
    hfToken: '${HF_TOKEN}',
  });
  assert.deepEqual(object(native.target).service, {
    devices: [0, 1],
    model: 'candidate',
    base_url: 'http://127.0.0.1:8000/v1',
    api_key: '${CANDIDATE_KEY}',
  });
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
      run: { includeTaskAnswer: true },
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
  assert.deepEqual(loaded.experiment.run.taskIds, ['task/a']);
  assert.equal(loaded.experiment.run.includeTaskAnswer, true);
  assert.equal(loaded.experiment.solver.name, 'agentbundle');
  assert.equal(loaded.experiment.solver.config.path, join(directory, 'bundle'));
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
      ...settings,
    };
    const before = structuredClone(config);
    const native = await agentbenchConfiguration(
      config,
      { taskIds: ['task/a'] },
      { directory: '/bundle' },
      directory,
    );
    assert.deepEqual(object(native.run).preparation, expected[index]);
    assert.deepEqual(config, before, 'input configuration remains unchanged');
  }
});
