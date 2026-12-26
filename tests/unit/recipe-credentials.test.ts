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

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  credentialReferences,
  lockedCredentials,
  recipeCredentials,
} from '../../src/runtime/loaders/recipe-credentials.js';
import { createRuntime, Recipe } from '../../src/index.js';
import { readYaml } from '../../src/shared/yaml.js';
import { object } from '../../src/shared/json.js';
import { resolve } from 'node:path';

test('only the Harness Evaluator binding contributes authentication aliases', () => {
  const business = { token: { type: 'word' }, query: '?key=sort' };
  const refs = credentialReferences({
    application: { plugin: 'application.harness', config: business },
    policy: { config: business },
    bindings: {
      agent: { plugin: 'agent.pi', config: { api_key: '${WORKER_REF}' } },
      proposer: { plugin: 'custom', config: business },
      evaluator: {
        plugin: 'evaluator.agentbench',
        config: {
          services: { default: { api_key: '${SOLVER_REF}' } },
        },
      },
    },
  });
  assert.deepEqual(refs, new Set(['SOLVER_REF']));
  for (const [app, plugin] of [
    ['application.inference', 'evaluator.inferencebench'],
    ['application.kernel', 'evaluator.operatorbench'],
    ['application.harness', 'evaluator.gym'],
    ['application.harness', 'evaluator.custom'],
    ['application.custom', 'evaluator.agentbench'],
  ] as const) {
    const recipe = {
      application: { plugin: app },
      bindings: { evaluator: { plugin, config: business } },
    };
    assert.equal(credentialReferences(recipe), undefined);
    assert.equal(
      lockedCredentials({ recipe, credentialVariables: ['OTHER'] }),
      undefined,
    );
  }
});

test('full Harness Recipe validates the resolved Evaluator before execution', async (t) => {
  const runtime = await createRuntime({ homeDirectory: false });
  t.after(() => runtime.dispose());
  const sourcePath = resolve('examples/harness/dsh-wikiskill/recipe.yaml');
  const raw = await readYaml(sourcePath);
  const config = object(object(object(raw.bindings).evaluator).config);
  const service = object(object(config.services).default);
  const load = () => Recipe.fromJSON(raw, runtime.registry, { sourcePath });
  await load();
  service.api_key = 'fixture-literal';
  await assert.rejects(load, /api_key must be an environment reference/);
  service.api_key = '${SOLVER_REF}';
  object(config.benchmark).config = { query: '?sig=fixture' };
  await assert.rejects(load, /credential-free URL/);
});

test('inference and kernel Recipes keep benchmark-specific token settings at admission', async (t) => {
  const runtime = await createRuntime({ homeDirectory: false });
  t.after(() => runtime.dispose());
  for (const example of [
    'inference/parameter-grid/recipe.yaml',
    'kernel/transpose-copy-triton/recipe.search.yaml',
  ]) {
    const sourcePath = resolve('examples/artifacts', example);
    const raw = await readYaml(sourcePath);
    const config = object(object(object(raw.bindings).evaluator).config);
    const benchmark = object(object(config.benchmark).config);
    benchmark.token = { type: 'word' };
    const recipe = await Recipe.fromJSON(raw, runtime.registry, { sourcePath });
    assert.deepEqual(
      object(object(recipe.bindings.evaluator.config.benchmark).config).token,
      benchmark.token,
    );
    assert.equal(credentialReferences(recipe.toJSON()), undefined);
  }
});

test('the Codex native login template keeps override protection without any API key', async () => {
  const path = resolve('examples/harness/codex-greedy/runtime/recipe.yaml');
  assert.deepEqual(
    await recipeCredentials(await readYaml(path), path, true),
    new Set(),
  );
});
