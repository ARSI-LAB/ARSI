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

import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { createRuntime, Recipe } from '../../src/index.js';

test('ARSI Skill recipes load with their documented extensions', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-skill-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  // The starter and its Watchdog worker must resolve the same pre-build sources.
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({
      name: 'arsi',
      exports: { '.': './index.mjs', './contracts': './contracts.mjs' },
    }),
  );
  for (const [file, entry] of [
    ['index.mjs', 'index'],
    ['contracts.mjs', 'contracts/index'],
  ]) {
    const url = new URL(`../../src/${entry}.ts`, import.meta.url);
    await writeFile(join(root, file), `export * from ${JSON.stringify(url)};`);
  }
  for (const [name, extensions, recipes] of [
    ['minimal', ['extension'], ['recipe.yaml']],
    [
      'evolution',
      ['extension', 'evolution-extension'],
      [
        'model-recipe.yaml',
        'memory-recipe.yaml',
        'reflection-recipe.yaml',
        'evolution-recipe.yaml',
      ],
    ],
    [
      'terminalbench',
      ['terminalbench-extension'],
      ['terminalbench-recipe.yaml'],
    ],
  ]) {
    const dir = join(root, name);
    await cp('skills/arsi/assets/minimal', dir, { recursive: true });
    if (name !== 'minimal')
      await cp(join('skills/arsi/assets', name), dir, { recursive: true });
    const runtime = await createRuntime({
      rootDirectory: dir,
      homeDirectory: false,
      pluginDirectories: extensions.map((entry) => join(dir, entry)),
    });
    try {
      for (const recipe of recipes)
        await t.test(recipe, async () => {
          await Recipe.load(join(dir, recipe), runtime.registry);
        });
    } finally {
      await runtime.dispose();
    }
  }
  await t.test(
    'quickstart selects the improved candidate and resumes',
    async () => {
      await import(pathToFileURL(join(root, 'minimal/run.mjs')).href);
    },
  );
});
