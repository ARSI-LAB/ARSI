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

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { loadConfig } from 'arsi-evaluator';
import { prepareEvaluationConfig as harness } from '../../src/plugins/shared/evaluator-adapter/harness-config.js';
import { prepareEvaluationConfig as inference } from '../../src/plugins/evaluator-inferencebench/service.js';
import { prepareEvaluationConfig as kernel } from '../../src/plugins/evaluator-operatorbench/service.js';
import { prepareHarnessRecipe } from '../../src/runtime/loaders/harness-recipe.js';
import { object } from '../../src/shared/json.js';
import { readYaml } from '../../src/shared/yaml.js';

// Load the shipped Recipes through the same projections used by each binding.
// No benchmark, model, SSH service or accelerator is started.
const examples = [
  [
    'examples/harness/codex-greedy/runtime/swebench-pro/recipe.yaml',
    'harness',
    'swebench-pro',
    'codex',
  ],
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
    'examples/artifacts/inference/parameter-experts/recipe.yaml',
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

test('the Evaluator SDK resolves the shipped Recipe bindings', async (t) => {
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
  for (const [path, protocol, benchmark, solver = 'dsh'] of examples) {
    await t.test(path, async () => {
      const input = await readYaml(path);
      const short = input.algorithm === 'greedy';
      const recipe = short
        ? await prepareHarnessRecipe(input, resolve(path))
        : input;
      const binding = object(object(recipe.bindings).evaluator);
      const config = object(binding.config);
      if (!short) assert.equal(config.protocol, protocol);
      const projected =
        binding.plugin === 'evaluator.agentbench'
          ? harness(config, {
              directory,
              taskIds: [],
              execution: { directory, harness: solver },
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
      // These public Harness benchmarks resolve to the Harbor implementation.
      assert.equal(
        experiment.benchmark.name,
        protocol === 'harness' ? 'harbor' : benchmark,
      );
      if (protocol === 'harness')
        assert.equal(experiment.components.solver?.name, solver);
      if (benchmark === 'swebench-pro') {
        const config = object(experiment.benchmark.config);
        assert.equal(config.dataset, 'swebench-pro@2.0');
        assert.equal(config.grading, 'git-patch-replay');
        assert.equal(experiment.environment.name, 'docker');
        assert.equal(experiment.run.unitIds?.length, 1);
        assert.match(
          experiment.run.unitIds?.[0] ?? '',
          /^instance_ansible__ansible-/,
        );
      }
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
