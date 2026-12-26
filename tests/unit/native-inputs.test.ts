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
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  rm,
  realpath,
} from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { NativeInputs } from '../../src/runtime/loaders/native-inputs.js';
import { prepareHarnessRecipe } from '../../src/runtime/loaders/harness-recipe.js';
import { defaultHome } from '../../src/plugins/application-harness/native/discovery.js';
import { object, string } from '../../src/shared/json.js';
import type { JsonObject } from '../../src/contracts/json.js';

async function piProject(project: string) {
  const sdk = join(project, 'packages/coding-agent');
  await mkdir(join(sdk, 'src'), { recursive: true });
  await writeFile(
    join(project, 'package.json'),
    JSON.stringify({ scripts: { build: 'tsc' } }),
  );
  await writeFile(join(project, 'package-lock.json'), '{}');
  await writeFile(
    join(sdk, 'package.json'),
    JSON.stringify({
      name: '@earendil-works/pi-coding-agent',
      version: '1.1.0',
    }),
  );
  await writeFile(join(sdk, 'src/index.ts'), 'export {};');
}

test('native capture is private, repeatable and subordinate to explicit resources and source', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'inputs-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const relative = 'skills/check/SKILL.md';
  const skill = join(home, relative);
  await mkdir(join(home, 'skills/check'), { recursive: true });
  const before = '---\nname: check\ndescription: check\n---\nOriginal';
  await writeFile(skill, before);
  await writeFile(join(home, 'auth.json'), 'never capture');
  const recipe = join(root, 'rsi.yaml');
  const inputs = new NativeInputs({ home });
  t.after(() => inputs.dispose());
  async function expand(
    config: JsonObject = {},
    optimization: JsonObject = {},
    stage = inputs,
  ) {
    await writeFile(
      join(root, 'evaluation.yaml'),
      JSON.stringify({
        benchmark: 'gpqa',
        evaluation: { solver: { name: 'pi', config } },
      }),
    );
    return prepareHarnessRecipe(
      {
        algorithm: 'greedy',
        evaluation: 'evaluation.yaml',
        optimization: { editable: ['skill'], ...optimization },
      },
      recipe,
      {},
      stage,
    );
  }
  const app = (r: JsonObject) => object(object(r.application).config);
  const data = await expand();
  const captured = string(object(app(data).baseline).directory);
  assert.notEqual(captured, home);
  assert.deepEqual(inputs.metadata?.resources, ['skills/check']);
  await assert.rejects(readFile(join(captured, 'auth.json')), /ENOENT/);
  await writeFile(skill, 'changed');
  const retry = new NativeInputs({ home: join(root, 'not-installed') });
  retry.previous = { recipe: data, installation: inputs.metadata! };
  const next = await expand({}, {}, retry);
  assert.equal(object(app(next).baseline).directory, captured);
  assert.equal(await readFile(join(captured, relative), 'utf8'), before);
  assert.equal(app(await expand({}, { discovery: false })).baseline, undefined);
  const target = {
    home,
    scope: 'project' as const,
    executable: process.execPath,
  };
  for (const config of [{}, { resources: {} }] as JsonObject[]) {
    const clean = new NativeInputs(target);
    const recipe = await expand(config, { discovery: false }, clean);
    assert.deepEqual(clean.metadata, { solver: 'pi', ...target });
    const resume = new NativeInputs();
    resume.previous = { recipe, installation: clean.metadata! };
    await expand(config, { discovery: false }, resume);
    assert.deepEqual(resume.metadata, clean.metadata);
  }
  await assert.rejects(expand({}, { discovery: 'false' }), /boolean/);
  assert.equal(app(await expand({ resources: {} })).baseline, undefined);
  const project = join(root, 'src');
  await piProject(project);
  const fixed = app(await expand({ runtime: { path: project } }));
  assert.equal(fixed.editSource, false);
  assert.equal(fixed.resources, undefined);
  assert.equal(object(fixed.baseline).directory, project);
  assert.equal(
    object(app(await expand({ resources: { path: captured } })).baseline)
      .directory,
    captured,
  );
  const full: JsonObject = {
    application: { plugin: 'application.harness', config: {} },
    bindings: {
      evaluator: {
        plugin: 'evaluator.agentbench',
        config: {
          benchmark: 'gpqa',
          evaluation: {
            solver: { name: 'pi', config: { resources: { path: captured } } },
          },
        },
      },
    },
  };
  await prepareHarnessRecipe(full, recipe, {}, inputs);
  assert.equal(app(full).harness, 'pi');
  assert.equal(object(app(full).baseline).directory, captured);
  app(full).harness = 'dsh';
  await assert.rejects(
    prepareHarnessRecipe(full, recipe, {}, inputs),
    /another Harness/,
  );
  await inputs.dispose();
  await assert.rejects(readFile(join(captured, relative)), /ENOENT/);
  assert.equal(await readFile(skill, 'utf8'), 'changed');
});

test('explicit data directories take precedence over native home bases', (t) => {
  for (const [solver, direct, parent, suffix] of [
    ['jiuwenswarm', 'JIUWENSWARM_DATA_DIR', 'JIUWENSWARM_HOME', '.jiuwenswarm'],
    ['opencode', 'OPENCODE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'opencode'],
  ] as const) {
    for (const key of [direct, parent]) {
      const saved = process.env[key];
      t.after(() => {
        if (saved === undefined) delete process.env[key];
        else process.env[key] = saved;
      });
    }
    const base = join(tmpdir(), 'parent');
    process.env[parent] = base;
    delete process.env[direct];
    assert.equal(defaultHome(solver), join(base, suffix));
    process.env[direct] = join(tmpdir(), 'separate');
    assert.equal(defaultHome(solver), process.env[direct]);
    process.env[direct] = 'relative';
    assert.throws(() => defaultHome(solver), /absolute/);
  }
});

test('short and full inputs agree on runtime, resource origin and source scope', async (t) => {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), 'recipe-equivalence-')),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  const home = join(dir, 'home');
  await mkdir(join(home, 'skills/check'), { recursive: true });
  await writeFile(
    join(home, 'skills/check/SKILL.md'),
    '---\nname: check\ndescription: verify\n---\nCheck.',
  );
  const project = join(dir, 'project');
  await piProject(project);
  const cases: JsonObject[] = [
    {},
    { runtime: { version: '1.1.0' } },
    { resources: {} },
    { resources: { path: home } },
    { runtime: { path: project } },
    { runtime: { path: project }, resources: { path: home } },
  ];
  for (const config of cases) {
    const template = {
      benchmark: 'gpqa',
      evaluation: { solver: { name: 'pi', config } },
    };
    const short = {
      algorithm: 'greedy',
      optimization: { editable: ['skill'] },
      evaluation: structuredClone(template),
    };
    const full = {
      schemaVersion: 'rsi.recipe/v1',
      application: { plugin: 'application.harness', config: {} },
      bindings: {
        evaluator: {
          plugin: 'evaluator.agentbench',
          config: structuredClone(template),
        },
      },
    };
    const normalize = async (raw: JsonObject) => {
      const inputs = new NativeInputs({ home });
      t.after(() => inputs.dispose());
      const recipe = await prepareHarnessRecipe(
        raw,
        join(dir, 'recipe.yaml'),
        {},
        inputs,
      );
      const app = object(object(recipe.application).config);
      const baseline = object(app.baseline ?? {}).directory;
      return {
        harness: app.harness,
        root: app.root ?? 'resources',
        source: baseline === project,
        resource: app.resources,
        installed: inputs.metadata?.resources,
        hasBaseline: !!baseline,
        evaluator: object(recipe.bindings).evaluator,
      };
    };
    const a = await normalize(short),
      b = await normalize(full);
    assert.deepEqual(a, b);
    assert.equal(
      !!a.installed,
      !config.resources && !object(config.runtime ?? {}).path,
    );
  }
});

test('a skipped release retains the explicit installation and version without capturing files', async (t) => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'home-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const target = {
    home,
    scope: 'project' as const,
    executable: process.execPath,
  };
  const inputs = new NativeInputs(target);
  t.after(() => inputs.dispose());
  assert.equal(await inputs.baseline('claudecode', '1.0.0'), undefined);
  assert.deepEqual(inputs.metadata, {
    ...target,
    solver: 'claudecode',
    version: process.versions.node,
    resources: [],
    skipped: 'Installed version differs from requested release',
  });
});
