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

import type { JsonObject, JsonValue } from '../../src/contracts/index.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { object } from '../../src/shared/json.js';
import { registerBuiltins } from '../../src/runtime/builtins.js';
import { prepareHarnessRecipe } from '../../src/runtime/loaders/harness-recipe.js';
import { Recipe } from '../../src/runtime/loaders/recipe.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { prepareEvaluationConfig } from '../../src/plugins/shared/evaluator-adapter/harness-config.js';
import {
  parseTarget,
  checkTarget,
} from '../../src/plugins/shared/file-application/target.js';

const config = {
  services: { default: { auth: 'native', model: 'fixture' } },
  benchmark: { name: 'gpqa' },
  environment: 'local',
  evaluation: {
    solver: { name: 'codex', config: { runtime: { version: '0.167.0' } } },
  },
  run: { maxUnits: 1 },
};

test('Greedy inherits Memory for tool-capable workers and respects Recipe overrides', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'greedy-memory-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const registry = new Registry();
  t.after(() => registry.dispose());
  await registerBuiltins(registry);
  await writeFile(join(root, 'eval.yaml'), JSON.stringify(config));
  const load = (overrides: JsonObject, lockedEvolution = false) =>
    Recipe.fromJSON(
      {
        algorithm: 'greedy',
        evaluation: 'eval.yaml',
        optimization: { editable: ['skill'], discovery: false },
        ...overrides,
      },
      registry,
      { sourcePath: join(root, 'recipe.yaml'), lockedEvolution },
    );
  const inherited = await load({});
  assert.equal(inherited.memory?.config.agentRef, 'agent');
  assert.ok(inherited.memory?.consumers.includes('proposer'));
  assert.deepEqual(inherited.memory?.trigger, {
    on: 'policy-completed',
    every: 1,
  });
  assert.equal(inherited.reflection, undefined);
  assert.equal(
    (await load({ memory: true })).memory?.digest,
    inherited.memory?.digest,
  );
  assert.equal((await load({ memory: false })).memory, undefined);
  assert.equal((await load({}, true)).memory, undefined);
  await writeFile(
    join(root, 'local.yaml'),
    'library: local\ndreaming: false\n',
  );
  const custom = await load({ memory: { configFile: './local.yaml' } });
  assert.equal(custom.memory?.library, 'local');
  assert.equal(custom.memory?.dreaming, false);
  await assert.rejects(load({ memory: 'yes' }), /memory/);

  const optimization = {
    editable: { skills: [{ name: 'review', operations: ['create'] }] },
    discovery: false,
  };
  const authored = await load({ optimization });
  assert.equal(authored.bindings.agent.config.textOnly, true);
  assert.equal(authored.memory, undefined);
  await assert.rejects(
    load({ optimization, memory: true }),
    /Dreaming requires an Agent with tools/,
  );
  const recordOnly = await load({
    optimization,
    memory: { configFile: './local.yaml' },
  });
  assert.equal(recordOnly.memory?.dreaming, false);
});

test('short recipe authorizes a single Markdown skill, preserves worker and rejects conflicting policy', async () => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-skill-'));
  try {
    const input = {
      algorithm: 'greedy',
      optimization: { editable: ['skill'] },
      evaluation: 'eval.yaml',
      worker: 'agent.codex',
    };
    const file = join(root, 'eval.yaml');
    await writeFile(file, JSON.stringify(config));
    const recipe = await prepareHarnessRecipe(input, join(root, 'rsi.yaml'));
    assert.equal(recipe.watchdog, undefined);
    for (const name of ['claudecode', 'pi', 'jiuwenswarm']) {
      await writeFile(
        file,
        JSON.stringify({
          ...config,
          evaluation: { solver: { ...config.evaluation.solver, name } },
        }),
      );
      const expanded = prepareHarnessRecipe(input, join(root, 'rsi.yaml'));
      const recipe = await expanded;
      assert.equal(object(recipe.policy).id, 'policy.greedy');
      assert.equal(object(object(recipe.application).config).harness, name);
    }
    await writeFile(file, JSON.stringify(config));
    const noFallback = await prepareHarnessRecipe(
      { ...input, watchdog: false },
      join(root, 'rsi.yaml'),
    );
    assert.equal(noFallback.watchdog, false);
    const application = object(object(recipe.application).config);
    assert.equal(application.baseline, undefined);
    assert.equal(object(recipe.policy).id, 'policy.greedy');
    const target = parseTarget(object(application.target).schema);
    const fileData = {
      content: Buffer.from('test').toString('base64'),
      mode: 420,
    };
    assert.equal(
      checkTarget({}, { 'skills/check/SKILL.md': fileData }, target).length,
      1,
    );
    assert.throws(() =>
      checkTarget({}, { 'skills/check/tool.js': fileData }, target),
    );
    assert.throws(() =>
      checkTarget(
        {},
        { 'skills/a/SKILL.md': fileData, 'skills/b/SKILL.md': fileData },
        target,
      ),
    );
    await writeFile(
      file,
      JSON.stringify({
        ...config,
        evaluation: {
          solver: { name: 'codex', config: { skills: 'disabled' } },
        },
      }),
    );
    await assert.rejects(
      prepareHarnessRecipe(input, join(root, 'rsi.yaml')),
      /does not allow/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test('project binds a separate build tree and native skills and enforces protected source globs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-project-'));
  try {
    await mkdir(join(root, 'custom'));
    await writeFile(join(root, 'custom', 'main.js'), 'export {};');
    await mkdir(join(root, 'native'));
    const evaluation = {
      ...config,
      evaluation: {
        solver: {
          name: 'codex',
          config: {
            runtime: {
              path: './custom',
              entry: { executable: 'node', args: ['main.js'] },
            },
            resources: { path: './native' },
          },
        },
      },
    };
    await writeFile(join(root, 'eval.yaml'), JSON.stringify(evaluation));
    const recipe = await prepareHarnessRecipe(
      {
        algorithm: 'greedy',
        evaluation: 'eval.yaml',
        optimization: {
          editable: ['source', 'skill'],
          source: {
            include: ['**/*.js'],
            protected: ['private/**'],
            changes: ['modify'],
          },
        },
      },
      join(root, 'rsi.yaml'),
    );
    const app = object(object(recipe.application).config);
    assert.equal(app.root, 'project');
    assert.equal(
      object(app.baseline).directory,
      await realpath(join(root, 'custom')),
    );
    assert.equal(app.resources, join(root, 'native'));
    const target = parseTarget(object(app.target).schema);
    const f = { content: Buffer.from('before').toString('base64'), mode: 420 };
    const g = { ...f, content: Buffer.from('after').toString('base64') };
    assert.equal(
      checkTarget(
        { 'source/main.js': f },
        { 'source/main.js': g, 'resources/skills/check/SKILL.md': g },
        target,
      ).length,
      2,
    );
    for (const path of [
      'source/private/hidden.js',
      'source/node_modules/pkg/index.js',
      'source/data.csv',
      'resources/skills/check/run.js',
    ])
      assert.throws(() => checkTarget({ [path]: f }, { [path]: g }, target));
    assert.throws(() => checkTarget({}, { 'source/main.js': g }, target));
    const resolved = prepareEvaluationConfig(evaluation, {
      taskIds: ['test:0'],
      directory: root,
      execution: { directory: root, root: 'project', resourceDigest: 'abc' },
    });
    assert.deepEqual(resolved.evaluation, {
      solver: {
        name: 'codex',
        config: {
          runtime: {
            path: join(root, 'source'),
            entry: { executable: 'node', args: ['main.js'] },
          },
          resources: { path: join(root, 'resources') },
        },
      },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('greedy derives the target and proposer from editable, never from the program source alone', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'greedy-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'project'));
  await writeFile(join(root, 'project/main.js'), 'export default 1;');
  const evaluation = {
    benchmark: { name: 'gpqa' },
    evaluation: {
      solver: {
        name: 'custom',
        config: {
          runtime: {
            path: './project',
            entry: { executable: 'node', args: ['main.js'] },
          },
        },
      },
    },
  };
  const expand = (optimization: JsonObject, algorithm = 'greedy') =>
    prepareHarnessRecipe(
      { algorithm, evaluation: 'eval.yaml', optimization },
      join(root, 'rsi.yaml'),
    );
  await writeFile(join(root, 'eval.yaml'), JSON.stringify(evaluation));
  const source = { include: ['main.js'] };
  const authored = await expand({
    editable: ['source'],
    source,
    strategy: 'test-source',
  });
  assert.equal(
    object(object(authored.application).config).authoredResources,
    true,
  );
  await assert.rejects(
    expand({ editable: ['skill'], strategy: 'test-source' }),
    /requires editable source/,
  );
  const scenarios: [JsonValue, boolean, boolean][] = [
    [['skill'], false, true],
    [['source'], true, false],
    [['skill', 'source'], true, true],
    [{ source: true }, true, false],
  ];
  for (const [editable, editsCode, editsSkill] of scenarios) {
    const recipe = await expand({ editable, ...(editsCode ? { source } : {}) });
    assert.equal(object(recipe.policy).id, 'policy.greedy');
    const app = object(object(recipe.application).config);
    assert.equal(app.editSource, editsCode);
    const target = parseTarget(object(app.target).schema);
    const file = {
      content: Buffer.from('change').toString('base64'),
      mode: 420,
    };
    const code = () =>
      checkTarget(
        { 'source/main.js': { ...file, content: 'YQ==' } },
        { 'source/main.js': file },
        target,
      );
    const skill = () =>
      checkTarget({}, { 'resources/skills/check/SKILL.md': file }, target);
    if (editsCode) assert.equal(code().length, 1);
    else assert.throws(code);
    if (editsSkill) assert.equal(skill().length, 1);
    else assert.throws(skill);
    const proposer = object(object(object(recipe.bindings).proposer).config);
    assert.equal(proposer.delivery, editsCode ? 'files' : 'skill');
  }
  for (const editable of [
    [],
    ['plugins'],
    ['skill', 'skill'],
    ['source', 'source'],
  ]) {
    await assert.rejects(expand({ editable }), /optimization.editable/);
  }
  await assert.rejects(
    expand({ editable: ['skill'], source }),
    /Select source/,
  );
  await assert.rejects(expand({ editable: ['source'] }), /optimization.source/);
  for (const legacy of ['skill', 'harness'])
    await assert.rejects(
      expand({ editable: ['skill'] }, legacy),
      /algorithm: greedy/,
    );
});
