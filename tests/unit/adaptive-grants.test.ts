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
import { processRuntime, trustFixture } from '../helpers/adaptive-trust.js';
import { Binding } from '../../src/runtime/loaders/binding.js';
import { resolveTrustLock } from '../../src/runtime/loaders/trust.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { gymDefinition } from '../../src/plugins/evaluator-gym/index.js';
import { gymContract, type PluginRuntime } from '../../src/contracts/index.js';
test('locks execution and editing independently', async (t) => {
  const f = await trustFixture({ pluginRuntime: processRuntime() });
  t.after(f.dispose);
  assert.equal((await f.run()).status, 'succeeded');
});
test('legacy Recipe still runs without adaptive options', async (t) => {
  const f = await trustFixture({});
  t.after(f.dispose);
  assert.equal((await f.run()).status, 'succeeded');
});

test('promotion-mode Gym bindings are immutable release authorities', async () => {
  const registry = new Registry();
  const base = {
    baseUrl: 'http://127.0.0.1:8411',
  };
  const binding = (name: string, mode: 'evaluate' | 'promote') =>
    Binding.resolve({
      name,
      required: gymContract,
      registry,
      override: {
        declaration: {
          plugin: 'evaluator.gym',
          config:
            mode === 'evaluate'
              ? {
                  mode,
                  ...base,
                  requestDefaults: {
                    adapter: 'fixture',
                    benchmark: 'fixture',
                    split: 'train_full',
                    tier: 'full',
                    seed: 1,
                  },
                }
              : {
                  mode,
                  ...base,
                  promotionDefaults: {
                    adapter: 'fixture',
                    benchmark: 'fixture',
                    seed: 1,
                  },
                },
        },
        directory: process.cwd(),
      },
    });
  try {
    registry.registerOperation(gymDefinition);
    const lock = resolveTrustLock({
      options: {
        pluginRuntime: processRuntime() as unknown as PluginRuntime,
      },
      bindings: {
        evaluator: binding('evaluator', 'evaluate'),
        promotion: binding('promotion', 'promote'),
      },
      registry,
    });
    assert.deepEqual(lock?.grants.immutable, ['promotion']);
  } finally {
    await registry.dispose();
  }
});
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { parse, stringify } from 'yaml';
import { object } from '../../src/shared/json.js';
test('retry cannot grant new services after an interrupted initialization', async (t) => {
  const f = await trustFixture({ pluginRuntime: processRuntime() }, () => {
    throw new Error('interrupted');
  });
  t.after(f.dispose);
  await assert.rejects(f.run(), /interrupted/);
  const path = join(f.manager.rootDirectory, 'recipe.yaml');
  const recipe = object(parse(await readFile(path, 'utf8')));
  object(recipe.pluginRuntime).added = {
    services: ['readCandidate'],
    invoke: [],
  };
  await writeFile(path, stringify(recipe));
  await assert.rejects(
    f.manager.run(path, { id: 'test', resume: true }),
    /locked experiment trust/,
  );
});
test('frozen binding config cannot change across resume', async (t) => {
  const f = await trustFixture(
    {
      pluginRuntime: processRuntime(),
      evolutionScope: { plugins: { immutable: { bindings: ['driver'] } } },
    },
    () => {
      throw new Error('interrupted');
    },
  );
  t.after(f.dispose);
  await assert.rejects(f.run(), /interrupted/);
  const path = join(f.manager.rootDirectory, 'recipe.yaml');
  const recipe = object(parse(await readFile(path, 'utf8')));
  object(object(recipe.bindings).driver).config = { changed: true };
  await writeFile(path, stringify(recipe));
  await assert.rejects(
    f.manager.run(path, { id: 'test', resume: true }),
    /immutable|locked experiment trust/,
  );
});
import { wikiFixture } from '../helpers/adaptive-wikiskill.js';
test('a scoped WikiSkill Recipe runs the unmodified training loop before any generated binding', async (t) => {
  const f = await wikiFixture();
  t.after(f.dispose);
  assert.equal((await f.run()).status, 'succeeded');
  assert.deepEqual(f.calls, ['v1', 't1', 'propose', 'h1']);
});
