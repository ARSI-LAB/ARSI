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
import { test, type TestContext } from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntime } from '../../src/runtime/context.js';
import { loadEnvironment } from '../../src/runtime/watchdog/recovery.js';

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'arsi-recovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, store: join(root, 'store') };
}
test('Watchdog checks inline and external Harness settings before writing recovery data', async (t) => {
  const { root, store } = await fixture(t);
  const rt = await createRuntime({
    rootDirectory: store,
    homeDirectory: false,
  });
  t.after(() => rt.dispose());
  const recipe = join(root, 'recipe.yaml');
  const config = { services: { default: { api_key: 'literal-test-marker' } } };
  await writeFile(join(root, 'evaluation.yaml'), JSON.stringify(config));
  for (const evaluation of [config, 'evaluation.yaml']) {
    await writeFile(
      recipe,
      JSON.stringify({
        algorithm: 'greedy',
        evaluation,
        optimization: { editable: ['skill'] },
      }),
    );
    await assert.rejects(rt.manager.run(recipe), /environment reference/);
  }
  assert.equal((await rt.manager.facts.list('watchdog-startups')).length, 0);
  await writeFile(
    recipe,
    JSON.stringify({
      application: { plugin: 'application.harness' },
      bindings: {
        evaluator: {
          plugin: 'evaluator.agentbench',
          config: {
            services: { default: { auth: 'native' } },
          },
        },
      },
    }),
  );
  const context = { recipePath: recipe, credentialVariables: [] };
  for (const key of ['MODEL_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']) {
    await writeFile(
      join(root, 'environment.json'),
      JSON.stringify({ [key]: 'fixture' }),
    );
    await assert.rejects(loadEnvironment(root, context), /cannot override/);
  }
  await writeFile(
    join(root, 'environment.json'),
    '{"SERVICE_URL":"https://example.org/?sig=fixture"}',
  );
  await assert.rejects(loadEnvironment(root, context), /credential-free URL/);
});

test('ordinary Watchdog environments keep their original validation without Harness filters', async (t) => {
  const { root } = await fixture(t);
  const context = { recipePath: join(root, 'recipe.yaml') };
  const env = { TOKEN: 'word', QUERY: '?key=sort' };
  await writeFile(join(root, 'environment.json'), JSON.stringify(env));
  assert.deepEqual(await loadEnvironment(root, context), env);
  await writeFile(join(root, 'environment.json'), '{"BAD=KEY":"value"}');
  await assert.rejects(
    loadEnvironment(root, context),
    /Invalid Watchdog environment/,
  );
});

test('Watchdog protects all aliases from the original, locked and current Evaluator template', async (t) => {
  const { root } = await fixture(t);
  const settings = join(root, 'elsewhere', 'settings');
  await mkdir(settings, { recursive: true });
  const recipePath = join(root, 'recipe.yaml');
  const recipe = {
    algorithm: 'greedy',
    evaluation: 'evaluation.yaml',
    optimization: { editable: ['skill'] },
    worker: { config: { api_key: '${WORKER_KEY}' } },
  };
  await writeFile(join(settings, 'recipe.yaml'), JSON.stringify(recipe));
  const template = join(root, 'evaluation.yaml');
  await writeFile(
    template,
    JSON.stringify({
      services: {
        default: { api_key: '${SOLVER_KEY}' },
        judge: { api_key: '${GRADER}' },
      },
      gateways: { proxy: { api_key: '${PROXY_KEY}' } },
      benchmark: { config: { hfToken: '${DATA_KEY}' } },
    }),
  );
  const context = { recipePath, credentialVariables: ['PREVIOUS_KEY'] };
  for (const key of [
    'PREVIOUS_KEY',
    'SOLVER_KEY',
    'GRADER',
    'PROXY_KEY',
    'DATA_KEY',
    'HF_TOKEN',
  ]) {
    await writeFile(
      join(settings, 'environment.json'),
      JSON.stringify({ [key]: 'synthetic' }),
    );
    await assert.rejects(loadEnvironment(settings, context), /cannot override/);
  }
  await writeFile(
    join(settings, 'environment.json'),
    '{"RETRY_DELAY":"2","WORKER_KEY":"fixture"}',
  );
  assert.deepEqual(await loadEnvironment(settings, context), {
    RETRY_DELAY: '2',
    WORKER_KEY: 'fixture',
  });
  await rm(template);
  await assert.rejects(loadEnvironment(settings, context), { code: 'ENOENT' });
});

test('default watchdog assigns an experiment ID to a short recipe before launching the worker', async (t) => {
  const { root, store } = await fixture(t);
  const rt = await createRuntime({
    rootDirectory: store,
    homeDirectory: false,
  });
  t.after(() => rt.dispose());
  const recipe = join(root, 'rsi.yaml');
  await writeFile(
    recipe,
    JSON.stringify({
      algorithm: 'greedy',
      evaluation: 'missing.yaml',
      optimization: { editable: ['skill'] },
    }),
  );
  const controller = new AbortController();
  let started = false;
  await assert.rejects(
    rt.manager.run(recipe, {
      signal: controller.signal,
      onLogRedactor() {
        started = true;
        controller.abort();
      },
    }),
  );
  assert.ok(started);
  const startups = await rt.manager.facts.list('watchdog-startups');
  assert.ok(
    startups.some(
      (row) =>
        row.recipeId === 'native-skill' &&
        /^native-skill-/.test(String(row.id)),
    ),
  );
});
