import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate } from '../../src/shared/schema.js';
import { operatorbenchConfigSchema as configSchema } from '../../src/plugins/evaluator-operatorbench/schema.js';
import { RuntimeContext } from '../../src/contracts/index.js';
import {
  createOperatorbench,
  prepareEvaluationConfig,
} from '../../src/plugins/evaluator-operatorbench/service.js';
import { operatorbenchDefinition } from '../../src/plugins/evaluator-operatorbench/index.js';
import { Registry } from '../../src/runtime/registry/index.js';

test('full-call delivery uses the upstream verifier defaults and honors explicit protocol values', () => {
  const plan = (config: Record<string, number>) => {
    const sdk = prepareEvaluationConfig(
      { benchmark: { name: 'kernel', config } },
      {
        operation: 'full-call',
        selected: { id: 'fixed', seed: 42 },
        directory: '.',
        manifest: 'manifest.json',
      },
    );
    assert.ok(typeof sdk.benchmark === 'object' && sdk.benchmark.config);
    const { warmup, repeat, rtol, atol } = sdk.benchmark.config;
    return { warmup, repeat, rtol, atol };
  };
  assert.deepEqual(plan({}), {
    warmup: 25,
    repeat: 100,
    rtol: 0.0005,
    atol: 0.0005,
  });
  const explicit = { warmup: 1, repeat: 2, rtol: 0, atol: 0 };
  assert.deepEqual(plan(explicit), explicit);
});

test('operatorbench requires its task directory and an SDK benchmark', async (t) => {
  const registry = new Registry();
  t.after(() => registry.dispose());
  registry.registerOperation(operatorbenchDefinition);
  const definition = registry.get(operatorbenchDefinition.id);
  await assert.rejects(
    definition.create({ benchmark: 'kernel' }, new RuntimeContext()),
    /required property 'task'/,
  );
  await assert.rejects(
    definition.create(
      { mode: 'sdk', task: { directory: '/unused' } },
      new RuntimeContext(),
    ),
    /required property 'benchmark'/,
  );
});

test('operatorbench rejects invalid bound configs before acquiring a candidate, writing inputs or charging', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'rsi-invalid-operator-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const context = new RuntimeContext().extend({
    directory,
    signal: new AbortController().signal,
    withInstance: async () =>
      assert.fail('Invalid config acquired a candidate'),
    charge: async () => assert.fail('Invalid config charged the budget'),
  });
  const task = {
    directory: fileURLToPath(
      new URL(
        '../../examples/artifacts/kernel/transpose-copy-triton/task/',
        import.meta.url,
      ),
    ),
  };
  for (const [overrides, error] of [
    [{ fixtures: 'unused' }, /unknown field fixtures/],
    [{ services: {} }, /services is owned by RSI/],
    [{ benchmark: 'agentx' }, /benchmark.name=kernel/],
    [
      { benchmark: { name: 'kernel', config: { manifest: 'external.json' } } },
      /manifest is owned by RSI/,
    ],
    [{ output: { directory: 'external' } }, /output.directory is owned by RSI/],
    [
      {
        services: {
          default: {
            model: 'fixture',
            base_url: 'unused',
            api_key: '${TEST_KEY}',
          },
        },
      },
      /services is owned by RSI/,
    ],
  ] as const) {
    const operation = await createOperatorbench(
      { task, benchmark: 'kernel', ...overrides },
      context,
    );
    try {
      await assert.rejects(
        operation.execute(
          { action: 'evaluate', candidateRef: 'candidate', caseIds: ['fixed'] },
          context,
        ),
        error,
      );
    } finally {
      await operation.dispose();
    }
  }
  assert.deepEqual(await readdir(directory), []);
});

test('operatorbench accepts native SDK configuration without redundant mode and timing settings', () => {
  validate(
    configSchema,
    {
      task: { directory: '/fixture/task' },
      benchmark: { name: 'kernel', config: { profiling: { roundNum: 0 } } },
    },
    'operatorbench config',
  );
});

test('operatorbench accepts configured timing counts and SDK resource controls above former ceilings', () => {
  validate(
    configSchema,
    {
      task: { directory: '/fixture/task' },
      benchmark: {
        name: 'kernel',
        config: {
          warmup: 10001,
          repeat: 4097,
          outputLimitBytes: 4 * 1024 * 1024,
          cleanupGraceMs: 500,
          cleanupTimeoutMs: 5000,
          profiling: { enabled: false, cacheMaxEntries: 1024, retryDelayMs: 0 },
        },
      },
      run: { timeoutSeconds: 60 },
    },
    'operatorbench config',
  );
});
