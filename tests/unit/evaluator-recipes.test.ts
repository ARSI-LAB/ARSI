import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadConfig } from 'arsi-evaluator';
import { prepareEvaluationConfig as harness } from '../../src/plugins/shared/evaluator-adapter/harness-config.js';
import { prepareEvaluationConfig as inference } from '../../src/plugins/evaluator-inferencebench/service.js';
import { prepareEvaluationConfig as kernel } from '../../src/plugins/evaluator-operatorbench/service.js';
import { object } from '../../src/shared/json.js';
import { readYaml } from '../../src/shared/yaml.js';

// Load the shipped Recipes through the same projections used by each binding.
// No benchmark, model, SSH service or accelerator is started.
const examples = [
  ['examples/harness/dsh-gepa/recipe.yaml', 'harness', 'workbuddy'],
  ['examples/harness/dsh-harness2/recipe.yaml', 'harness', 'workbuddy'],
  ['examples/harness/dsh-wikiskill/recipe.yaml', 'harness', 'terminalbench'],
  [
    'skills/arsi/assets/terminalbench/terminalbench-recipe.yaml',
    'harness',
    'terminalbench',
  ],
  [
    'examples/artifacts/inference/parameter-agent/recipe.yaml',
    'infer-engine',
    'aisbench',
  ],
  [
    'examples/artifacts/inference/parameter-grid/recipe.yaml',
    'infer-engine',
    'agentx',
  ],
  [
    'examples/artifacts/inference/parameter-tpe/recipe.yaml',
    'infer-engine',
    'agentx',
  ],
  [
    'examples/artifacts/kernel/transpose-copy-triton/recipe.search.yaml',
    'operator',
    'kernel',
  ],
] as const;

test('the Evaluator SDK resolves the shipped full Recipe bindings', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'arsi-sdk-recipes-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const networkConfigPath = join(directory, 'network.yaml');
  await writeFile(networkConfigPath, '{}\n');
  const env = {
    EVALUATOR_CACHE_DIR: join(directory, 'cache'),
    MODEL_ENDPOINT: 'http://127.0.0.1:8000/v1',
    SOLVER_MODEL_ENDPOINT: 'http://127.0.0.1:8000/v1',
    MODEL_API_KEY: 'fixture',
    MODEL_NAME: 'fixture',
    EVALUATOR_MODEL_NAME: 'fixture',
    GEPA_WORKBUDDY_CACHE: directory,
    GEPA_WORKBUDDY_SOURCE: directory,
    AGENTX_TOKENIZER: 'fixture/tokenizer',
    VLLM_API_KEY: 'fixture',
  };
  for (const [path, protocol, benchmark] of examples) {
    await t.test(path, async () => {
      const recipe = await readYaml(path);
      const binding = object(object(recipe.bindings).evaluator);
      const config = object(binding.config);
      assert.equal(config.protocol, protocol);
      const projected =
        binding.plugin === 'evaluator.agentbench'
          ? harness(config, {
              directory,
              taskIds: [],
              execution: { directory, harness: 'dsh' },
            })
          : binding.plugin === 'evaluator.inferencebench'
            ? inference(config, {
                directory,
                execution: {
                  model: 'owned',
                  baseUrl: env.MODEL_ENDPOINT,
                  credentialRef: 'VLLM_API_KEY',
                },
              })
            : kernel(config, {
                directory,
                selected: { id: 'fixture', seed: 1 },
                operation: 'evaluate',
                manifest: join(directory, 'manifest.json'),
              });
      const file = join(directory, 'evaluator.json');
      await writeFile(file, JSON.stringify(projected));
      const { experiment } = await loadConfig(file, {}, env, {
        networkConfigPath,
        validatePlugins: true,
      });
      assert.equal(experiment.protocol, protocol);
      assert.equal(object(projected.benchmark).name, benchmark);
      // Both public Harness benchmarks resolve to the Harbor implementation.
      assert.equal(
        experiment.benchmark.name,
        protocol === 'harness' ? 'harbor' : benchmark,
      );
      if (protocol === 'harness')
        assert.equal(experiment.components.solver?.name, 'dsh');
      if (protocol === 'infer-engine') {
        assert.equal(
          experiment.components.driver?.name,
          benchmark === 'agentx' ? 'agentx-replay' : 'aisbench-ssh',
        );
        assert.equal(experiment.services.default?.endpoint, env.MODEL_ENDPOINT);
      }
    });
  }
});
