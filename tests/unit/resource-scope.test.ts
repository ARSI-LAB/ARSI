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
import { join } from 'node:path';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { prepareHarnessRecipe } from '../../src/runtime/loaders/harness-recipe.js';
import { object } from '../../src/shared/json.js';
import type { JsonObject } from '../../src/contracts/json.js';
import {
  checkTarget,
  parseTarget,
  canModifyTargetFile,
} from '../../src/plugins/shared/file-application/target.js';

test('named resources enforce the same closed edit scope in a project and standalone CLI', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'selected-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const dir of ['source', 'math', 'style', 'calc'])
    await mkdir(join(root, dir));
  for (const name of ['math', 'style'])
    await writeFile(
      join(root, name, 'SKILL.md'),
      '---\nname: ' + name + '\ndescription: test\n---\nTest\n',
    );
  await writeFile(join(root, 'source/main.mjs'), 'console.log(1)');
  await writeFile(join(root, 'calc/index.mjs'), 'export default 1');
  await writeFile(join(root, 'agent.json'), '{"operation":"product"}');
  await writeFile(join(root, 'config.toml'), 'model_verbosity="low"');
  const run = async (
    project: boolean,
    editable: JsonObject,
    protect: JsonObject = {},
  ) => {
    const solver = project
      ? {
          name: 'custom',
          config: {
            runtime: {
              path: './source',
              entry: { executable: 'node', args: ['main.mjs'] },
            },
            resources: {
              plugins: ['calc'],
              skills: ['math', 'style'],
              nativeConfig: 'agent.json',
            },
          },
        }
      : {
          name: 'codex',
          config: {
            capabilities: { shell: 'disabled' },
            resources: {
              skills: ['style', 'math'],
              nativeConfig: 'config.toml',
              mcpServers: [
                {
                  name: 'calc',
                  transport: 'http',
                  url: 'https://localhost/mcp',
                },
              ],
            },
          },
        };
    await writeFile(
      join(root, 'evaluate.yaml'),
      JSON.stringify({ benchmark: 'gpqa', evaluation: { solver } }),
    );
    const recipe = await prepareHarnessRecipe(
      {
        algorithm: 'greedy',
        evaluation: 'evaluate.yaml',
        optimization: { editable, protected: protect },
      },
      join(root, 'rsi.yaml'),
    );
    const config = object(object(recipe.application).config);
    return parseTarget(object(config.target).schema);
  };
  const project = await run(
    true,
    { plugins: ['calc'] },
    { skills: ['style'], nativeConfig: true },
  );
  const file = { content: 'YQ==', mode: 420 };
  const changed = { content: 'Yg==', mode: 420 };
  const plugin = 'resources/plugins/calc/index.mjs';
  assert.equal(
    checkTarget({ [plugin]: file }, { [plugin]: changed }, project).length,
    1,
  );
  for (const p of [
    'source/main.mjs',
    'resources/skills/style/SKILL.md',
    'resources/native/config.json',
    'resources/skills/math/SKILL.md',
    'resources/plugins/calc2/index.mjs',
  ]) {
    assert.throws(() => checkTarget({ [p]: file }, { [p]: changed }, project));
  }
  const partial = await run(true, {
    plugins: [{ name: 'calc', include: ['index.mjs'] }],
  });
  assert.equal(canModifyTargetFile(partial, plugin), true);
  for (const file of [
    'package.json',
    'index.mjs.bak',
    'hooks/pre.js',
    'skills/foo/SKILL.md',
  ])
    assert.equal(
      canModifyTargetFile(partial, 'resources/plugins/calc/' + file),
      false,
    );
  for (const include of [
    [],
    [''],
    ['/tmp'],
    ['..'],
    ['../math'],
    ['./index.mjs'],
    ['*'],
    ['index.mjs', 'index.mjs'],
    ['index.mjs/../index.mjs'],
    ['hooks\\pre.js'],
  ]) {
    await assert.rejects(run(true, { plugins: [{ name: 'calc', include }] }));
  }
  await assert.rejects(
    run(
      true,
      { plugins: ['calc'] },
      { plugins: [{ name: 'calc', include: ['index.mjs'] }] },
    ),
    /conflicting/,
  );
  const cli = await run(
    false,
    { skills: ['math'], mcpServers: ['calc'], nativeConfig: true },
    { skills: ['style'] },
  );
  for (const p of [
    'skills/math/SKILL.md',
    'skills/math/references/note',
    'native/config.toml',
    'mcp/calc.json',
  ])
    assert.equal(canModifyTargetFile(cli, p), true);
  for (const p of [
    'skills/math2/SKILL.md',
    'skills/style/SKILL.md',
    'mcp/new.json',
  ])
    assert.equal(canModifyTargetFile(cli, p), false);
  await assert.rejects(
    run(false, { skills: ['math'] }, { skills: ['math'] }),
    /conflicting/,
  );
  await assert.rejects(run(true, { plugins: ['*'] }), /literal/);
  await assert.rejects(run(true, { skills: ['unknown'] }), /Missing/);
  await assert.rejects(run(false, { plugins: ['calc'] }));
  await assert.rejects(run(false, {}));
});

test('the native plugin example grants just one existing skill file and preserves the manifests', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'codex-plugin-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp('examples/harness/codex-greedy/runtime/plugin', dir, {
    recursive: true,
  });
  // A multi-client plugin also has a second manifest outside the editable Skill.
  const plugin = join(dir, 'arithmetic');
  await cp(join(plugin, '.codex-plugin'), join(plugin, '.claude-plugin'), {
    recursive: true,
  });
  const path = join(dir, 'recipe.yaml');
  const { readFile } = await import('node:fs/promises');
  const { parse } = await import('yaml');
  const input = object(parse(await readFile(path, 'utf8')));
  const recipe = await prepareHarnessRecipe(input, path);
  const config = object(object(recipe.application).config);
  const target = parseTarget(object(config.target).schema);
  const file = 'plugins/arithmetic/skills/check-product/SKILL.md';
  assert.equal(canModifyTargetFile(target, file), true);
  for (const denied of [
    '.codex-plugin/plugin.json',
    '.claude-plugin/plugin.json',
    'skills/check-product/references/format.md',
    'skills/check-product/new.md',
    'hooks/hooks.json',
  ])
    assert.equal(
      canModifyTargetFile(target, 'plugins/arithmetic/' + denied),
      false,
    );
  const payload = { content: 'YQ==', mode: 420 };
  assert.throws(() =>
    checkTarget({}, { 'plugins/arithmetic/new.js': payload }, target),
  );
});

test('DSH and Hermes keep plugin files protected when only a standalone skill is selected', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'separate-skill-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'audit'));
  await mkdir(join(root, 'check'));
  await writeFile(
    join(root, 'audit/package.json'),
    JSON.stringify({ name: 'audit' }),
  );
  await writeFile(join(root, 'audit/plugin.yaml'), 'name: audit');
  await writeFile(
    join(root, 'check/SKILL.md'),
    '---\nname: check\ndescription: Verify\n---\nVerify results.',
  );
  for (const name of ['dsh', 'hermes']) {
    const solver = {
      name,
      config: {
        resources: {
          plugins: ['audit'],
          skills: ['check'],
          mcpServers: [
            {
              name: 'proof',
              transport: 'http',
              url: 'http://localhost:4444/mcp',
            },
          ],
        },
      },
    };
    await writeFile(
      join(root, 'eval.yaml'),
      JSON.stringify({ benchmark: 'gpqa', evaluation: { solver } }),
    );
    const recipe = await prepareHarnessRecipe(
      {
        algorithm: 'greedy',
        evaluation: 'eval.yaml',
        optimization: { editable: { skills: ['check'] } },
      },
      join(root, 'rsi.yaml'),
    );
    const config = object(object(recipe.application).config);
    const target = parseTarget(object(config.target).schema);
    assert.equal(canModifyTargetFile(target, 'skills/check/SKILL.md'), true);
    assert.equal(
      canModifyTargetFile(target, 'plugins/audit/plugin.yaml'),
      false,
    );
    assert.equal(
      canModifyTargetFile(target, 'plugins/audit/package.json'),
      false,
    );
  }
});
