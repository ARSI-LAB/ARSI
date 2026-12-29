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
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JsonObject } from '../../src/contracts/index.js';
import { createRuntime } from '../../src/runtime/context.js';
import { Recipe } from '../../src/runtime/loaders/recipe.js';
import { lockHarnessRuntime } from '../../src/plugins/shared/evaluator-adapter/harness-runtime.js';
import { NativeInputs } from '../../src/runtime/loaders/native-inputs.js';
import { FileArtifacts } from '../../src/runtime/storage/index.js';
import { prepareHarnessRecipe } from '../../src/runtime/loaders/harness-recipe.js';
import { object, string } from '../../src/shared/json.js';
import { prepareEvaluationConfig } from '../../src/plugins/shared/evaluator-adapter/harness-config.js';
import {
  parseTarget,
  canModifyTargetFile,
} from '../../src/plugins/shared/file-application/target.js';

async function fixture(t: test.TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'arsi-merge-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const artifacts = new FileArtifacts(join(root, 'store'));
  const skill = async (base: string, name: string) => {
    const dir = join(root, base, 'skills', name);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'SKILL.md'),
      '---\nname: ' + name + '\ndescription: Verify.\n---\n' + base + '\n',
    );
  };
  await skill('original', 'keep');
  await skill('extra', 'calc');
  const target = {
    schema: {
      schemaVersion: 'rsi.target/v1',
      id: 'local',
      entries: [
        {
          path: 'skills/keep/SKILL.md',
          kind: 'file',
          description: 'Edit this Skill',
          changes: ['modify'],
        },
      ],
    },
  };
  async function load(
    app: JsonObject,
    resources: JsonObject = { skills: ['./extra/skills/calc'] },
    runtime: JsonObject = { version: '0.167.0' },
  ) {
    const inputs = new NativeInputs(undefined, artifacts);
    t.after(() => inputs.dispose());
    const config: JsonObject = { ...app, target };
    const evaluation: JsonObject = {
      services: { default: { model: 'fixture', auth: 'native' } },
      benchmark: { name: 'gpqa' },
      evaluation: {
        solver: {
          name: 'codex',
          config: { runtime, resources },
        },
      },
    };
    await prepareHarnessRecipe(
      {
        application: { plugin: 'application.harness', config },
        bindings: {
          evaluator: { plugin: 'evaluator.agentbench', config: evaluation },
        },
      },
      join(root, 'recipe.yaml'),
      {},
      inputs,
    );
    return { config, evaluation, inputs };
  }
  return { root, artifacts, skill, load, target };
}

test('full Recipe merges file lists once, leaves the Target unchanged and isolates the original trees', async (t) => {
  const { root, load, target } = await fixture(t);
  const { config, evaluation, inputs } = await load({
    baseline: { directory: './original' },
  });
  const dir = string(object(config.baseline).directory);
  assert.deepEqual((await readdir(join(dir, 'skills'))).sort(), [
    'calc',
    'keep',
  ]);
  assert.deepEqual(await readdir(join(root, 'original/skills')), ['keep']);
  assert.equal(
    canModifyTargetFile(parseTarget(target.schema), 'skills/calc/SKILL.md'),
    false,
  );
  await rm(join(root, 'extra'), { recursive: true });
  const projected = prepareEvaluationConfig(evaluation, {
    directory: root,
    taskIds: ['test:0'],
    execution: { directory: dir, root: 'resources', resourceDigest: 'ok' },
  });
  assert.deepEqual(
    object(object(object(object(projected).evaluation).solver).config)
      .resources,
    { path: dir },
  );
  assert.match(
    await readFile(join(dir, 'skills/calc/SKILL.md'), 'utf8'),
    /extra/,
  );
  await inputs.dispose();
  await assert.rejects(readdir(dir), /ENOENT/);
});

test('a project or artifact merges the extra root without touching source or widening permissions', async (t) => {
  const { root, load, artifacts, skill } = await fixture(t);
  const project = join(root, 'project');
  await mkdir(join(project, 'source'), { recursive: true });
  await writeFile(join(project, 'source/main.js'), 'original');
  await skill('project/resources', 'keep');
  const resourceRef = await artifacts.capture(join(root, 'original'));
  const artifactRef = await artifacts.capture(project);
  for (const app of [
    { baseline: { artifactRef: resourceRef } },
    { root: 'project', baseline: { artifactRef } },
    {
      root: 'project',
      baseline: { directory: join(project, 'source') },
      resources: './original',
    },
  ]) {
    const { config } = await load(object(app), { path: './extra' });
    const base = string(object(config.baseline).directory);
    if (config.root === 'project')
      assert.equal(await readFile(join(base, 'main.js'), 'utf8'), 'original');
    assert.deepEqual(
      (await readdir(join(string(config.resources ?? base), 'skills'))).sort(),
      ['calc', 'keep'],
    );
  }
});

test('conflicting resource IDs fail before publication, for both lists and directories', async (t) => {
  const { load, root, skill } = await fixture(t);
  await skill('extra', 'keep');
  for (const selection of [
    { skills: ['./extra/skills/keep'] },
    { path: './extra' },
  ]) {
    await assert.rejects(
      load({ baseline: { directory: './original' } }, object(selection)),
      /resource conflict.*skills\/keep/i,
    );
  }
  assert.match(
    await readFile(join(root, 'original/skills/keep/SKILL.md'), 'utf8'),
    /original/,
  );
});

test('a source-only Target keeps explicitly supplied native files as fixed evaluation inputs', async (t) => {
  const { load, root } = await fixture(t);
  const { evaluation } = await load(
    { root: 'source', baseline: { directory: './original' } },
    { path: './extra' },
  );
  const projected = prepareEvaluationConfig(evaluation, {
    directory: root,
    taskIds: [],
    execution: { directory: root, root: 'source' },
  });
  assert.deepEqual(
    object(object(object(object(projected).evaluation).solver).config)
      .resources,
    { path: join(root, 'extra') },
  );
});

test('a runtime directory supplies source independently of fixed or editable resources', async (t) => {
  const { root, load } = await fixture(t);
  const source = join(root, 'source');
  await mkdir(source);
  await writeFile(join(source, 'main.js'), 'original');
  const runtime = {
    path: './source',
    entry: { executable: 'node', args: ['main.js'] },
  };
  const fixed = await load(
    { root: 'source' },
    { path: './extra' },
    { ...runtime },
  );
  assert.equal(object(fixed.config.baseline).directory, source);
  assert.equal(fixed.config.resources, undefined);
  const solver = object(object(fixed.evaluation.evaluation).solver);
  assert.deepEqual(object(solver.config).resources, {
    path: join(root, 'extra'),
  });

  for (const extra of [{}, { skills: ['./extra/skills/calc'] }]) {
    const { config } = await load({ resources: './original' }, object(extra), {
      ...runtime,
    });
    assert.equal(config.root, 'project');
    assert.equal(object(config.baseline).directory, source);
    assert.deepEqual((await readdir(join(root, 'original/skills'))).sort(), [
      'keep',
    ]);
    if (extra.skills)
      assert.deepEqual(
        (await readdir(join(string(config.resources), 'skills'))).sort(),
        ['calc', 'keep'],
      );
    else assert.equal(config.resources, './original');
  }
});

test('an empty side of a merge contributes no files and keeps the other Skill', async (t) => {
  const { root, load } = await fixture(t);
  await mkdir(join(root, 'empty'));
  for (const [directory, resources, name] of [
    ['./empty', { skills: ['./extra/skills/calc'] }, 'calc'],
    ['./original', { path: './empty' }, 'keep'],
  ] as const) {
    const { config } = await load(
      { baseline: { directory } },
      object(resources),
    );
    const dir = string(object(config.baseline).directory);
    assert.deepEqual(await readdir(join(dir, 'skills')), [name]);
    assert.equal(
      await readFile(join(dir, 'skills', name, 'SKILL.md'), 'utf8'),
      await readFile(
        join(
          root,
          name === 'calc' ? 'extra' : 'original',
          'skills',
          name,
          'SKILL.md',
        ),
        'utf8',
      ),
    );
  }
  assert.deepEqual(await readdir(join(root, 'empty')), []);
});

test('a full Recipe with a baseline inherits the Policy release before inspection and can override it', async (t) => {
  const { root, target } = await fixture(t);
  const rt = await createRuntime({ rootDirectory: root, homeDirectory: false });
  t.after(() => rt.dispose());
  const id = 'policy.harness-runtime';
  const policy = join(root, 'policy.yaml');
  const solver = (version?: string) => ({
    name: 'codex',
    config: version ? { runtime: { version } } : {},
  });
  await writeFile(
    policy,
    JSON.stringify({
      schemaVersion: 'rsi.policy/v1',
      id,
      input_schema: { type: 'object' },
      output_schema: { type: 'object' },
      require: { evaluator: { contract: 'contract.agentbench' } },
      defaults: {
        bindings: {
          evaluator: {
            plugin: 'evaluator.agentbench',
            config: { evaluation: { solver: solver('0.167.0') } },
          },
        },
      },
      steps: [{ id: 'evaluate', type: 'invoke', use: 'evaluator' }],
      output: {},
    }),
  );
  rt.registry.registerPolicy(id, policy);
  for (const version of [undefined, '0.171.0']) {
    const raw = {
      schemaVersion: 'rsi.recipe/v1',
      id: 'test.runtime',
      policy: { id },
      memory: false,
      reflection: false,
      watchdog: false,
      application: {
        plugin: 'application.harness',
        config: { baseline: { directory: './original' }, target },
      },
      bindings: {
        evaluator: {
          plugin: 'evaluator.agentbench',
          config: {
            environment: 'local',
            benchmark: { name: 'gpqa' },
            services: { default: { model: 'fixture', auth: 'native' } },
            evaluation: { solver: solver(version) },
          },
        },
      },
    };
    const options = { sourcePath: join(root, 'recipe.yaml') };
    const recipe = await Recipe.fromJSON(raw, rt.registry, options);
    const expected = { version: version ?? '0.167.0' };
    assert.deepEqual(recipe.requestedRuntime, expected);
    const lock = await lockHarnessRuntime(
      recipe.toJSON(),
      root,
      undefined,
      undefined,
      root,
      recipe.requestedRuntime,
    );
    assert.ok(lock);
    assert.deepEqual(lock.identity, expected);
    const restored = await Recipe.fromJSON(raw, rt.registry, {
      ...options,
      runtimeLock: lock,
    });
    assert.deepEqual(restored.requestedRuntime, expected);
  }
});
