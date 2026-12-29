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

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRuntime } from '../../src/runtime/context.js';

const plugin = resolve('tests/fixtures/watchdog');

export async function watchdogFixture(
  t,
  {
    step = { plugin: 'test.watchdog-step' },
    agent = {
      plugin: 'agent.codex',
      config: { executable: join(plugin, 'codex.cjs') },
    },
    extensions = [],
    live = false,
    ...overrides
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'arsi-watchdog-'));
  let runtime;
  t.after(async () => {
    try {
      await runtime?.dispose();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  runtime = await createRuntime({
    rootDirectory: root,
    homeDirectory: false,
    pluginDirectories: [
      plugin,
      ...extensions.map((name) => resolve('tests/fixtures', name)),
    ],
  });
  const path = join(root, 'recipe.yaml');
  const recipe = {
    schemaVersion: 'rsi.recipe/v1',
    policyExecution: { trust: 'strategy' },
    id: 'wd',
    application: { plugin: 'test.watchdog-app' },
    policy: { id: live ? 'policy.watchdog-live' : 'policy.watchdog-test' },
    bindings: { step, agent },
    memory: false,
    reflection: false,
    ...overrides,
  };
  await writeFile(path, JSON.stringify(recipe));
  const { manager } = runtime;
  return {
    root,
    runtime,
    manager,
    path,
    recipe,
    run: (options) =>
      manager.run(path, { id: recipe.id, signal: t.signal, ...options }),
  };
}
