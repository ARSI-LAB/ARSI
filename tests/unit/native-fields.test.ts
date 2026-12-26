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
import { validateFields } from '../../src/plugins/application-harness/field-validation.js';
import { verifyFields } from '../../src/plugins/application-harness/fields.js';
import { resourceScope } from '../../src/plugins/application-harness/resource-scope.js';
import { prepareHarnessRecipe } from '../../src/runtime/loaders/harness-recipe.js';
import { object } from '../../src/shared/json.js';
import { join } from 'node:path';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

test('named native leaves are bounded, including when checking sealed proposals', () => {
  const fields = {
    '/agents/max_threads': { type: 'integer', min: 1, max: 3 },
    '/plugins/a.b@local/enabled': { type: 'boolean' },
  };
  const before =
    'model_verbosity="low"\n[agents]\nmax_threads=2\n[plugins."a.b@local"]\nenabled=true';
  const after = before.replace('2', '3').replace('true', 'false');
  validateFields('config.toml', fields, before, after);
  const path = 'native/config.toml';
  for (const invalid of [
    after.replace('low', 'high'),
    after.replace('3', '3.5'),
    after.replace('3', '4'),
    after.replace('false', '"false"'),
    after + '\nextra=0',
  ]) {
    assert.throws(
      () =>
        verifyFields({ [path]: fields }, [
          {
            path,
            change: 'modify',
            before: Buffer.from(before).toString('base64'),
            after: Buffer.from(invalid).toString('base64'),
          },
        ]),
      /unauthorized/,
    );
  }
});
test('JSON and YAML protect sibling fields and reject ambiguous or unlisted values', () => {
  const rules = { '/mode': { type: 'string', values: ['auto', 'ask'] } };
  for (const [path, before] of [
    ['settings.json', '{"mode":"auto","count":1}'],
    ['config.yaml', 'mode: auto\ncount: 1'],
  ] as const) {
    validateFields(path, rules, before, before.replace('auto', 'ask'));
    for (const invalid of ['other', '1', 'sibling'])
      assert.throws(() =>
        validateFields(
          path,
          rules,
          before,
          invalid === 'sibling'
            ? before.replace('1', '2')
            : before.replace('auto', invalid),
        ),
      );
  }
  assert.throws(() =>
    validateFields('a.json', rules, '{"mode":"auto","mode":"ask"}'),
  );
  assert.throws(() => validateFields('a.yaml', rules, 'mode: auto\nmode: ask'));
});
test('two-file preset forwards only granted fields and requested per-step budget', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'home-recipe-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'resources/native'), { recursive: true });
  await writeFile(
    join(root, 'resources/native/config.toml'),
    '[agents]\nmax_threads=2\n',
  );
  await writeFile(
    join(root, 'e.yaml'),
    JSON.stringify({
      benchmark: 'gpqa',
      evaluation: {
        solver: {
          name: 'codex',
          config: { resources: { path: './resources' } },
        },
      },
    }),
  );
  const fields = { '/agents/max_threads': { type: 'integer', min: 1, max: 3 } };
  const run = (limit: number) =>
    prepareHarnessRecipe(
      {
        evaluation: 'e.yaml',
        algorithm: 'greedy',
        optimization: {
          editable: { nativeConfig: { fields } },
          constraints: { maxChangedFiles: limit },
        },
      },
      join(root, 'rsi.yaml'),
    );
  const config = object(object((await run(13)).application).config);
  assert.deepEqual(config.fieldScope, { 'native/config.toml': fields });
  assert.deepEqual(object(object(config.target).schema).constraints, {
    maxChangedFiles: 13,
    maxChangedBytes: 262144,
  });
  await assert.rejects(run(-1), /budget/);
});

test('rejects settings whose meaning differs across supported parsers', () => {
  const grants = { '/mode': { type: 'string' } };
  assert.throws(
    () => validateFields('config.yaml', grants, 'mode: safe\nfeature: off'),
    /Ambiguous/,
  );
  assert.throws(
    () =>
      validateFields(
        'config.json',
        grants,
        '{"mode":"safe","count":9007199254740993}',
      ),
    /Unsafe/,
  );
});

test('tool lists accept only complete configurations explicitly enumerated by the owner', () => {
  const config =
    '[mcp_servers.proof]\nenabled_tools=["read","audit"]\nenabled=true';
  const rules = {
    '/mcp_servers/proof/enabled_tools': {
      type: 'array',
      values: [['read'], ['read', 'audit']],
    },
  };
  validateFields('config.toml', rules, config, config.replace(',"audit"', ''));
  for (const value of [
    '[]',
    '["write"]',
    '["audit"]',
    '["read","read"]',
    '["read",3]',
  ])
    assert.throws(() =>
      validateFields(
        'config.toml',
        rules,
        config,
        config.replace('["read","audit"]', value),
      ),
    );
  for (const rule of [
    { type: 'array' },
    { type: 'array', values: ['read'] },
    { type: 'array', values: [['read', 'read']] },
  ])
    assert.throws(() =>
      validateFields(
        'config.toml',
        { '/mcp_servers/proof/enabled_tools': object(rule) },
        config,
      ),
    );
});

test('limit a subagent file to one role field and protect model and features', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'role-scope-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const agent = join(root, 'subagents', 'reviewer');
  await mkdir(agent, { recursive: true });
  const config =
    'model="current"\ndeveloper_instructions="before"\n[features]\nshell_tool=false';
  await writeFile(join(agent, 'agent.toml'), config);
  const fields = { '/developer_instructions': { type: 'string' } };
  const select = { name: 'reviewer', include: ['agent.toml'], fields };
  const scope = await resourceScope(
    'codex',
    root,
    true,
    { subagents: [select] },
    {},
  );
  const path = 'resources/subagents/reviewer/agent.toml';
  assert.deepEqual(scope.fieldScope, { [path]: fields });
  assert.deepEqual(scope.entries[0]?.changes, ['modify']);
  validateFields(path, fields, config, config.replace('before', 'after'));
  assert.throws(() =>
    validateFields(path, fields, config, config.replace('false', 'true')),
  );
  assert.throws(() =>
    validateFields(path, fields, config, config.replace('current', 'other')),
  );
  for (const invalid of [
    { name: 'reviewer', fields },
    { ...select, changes: ['delete'] },
    { ...select, include: ['agent.toml', 'agent.toml'] },
  ])
    await assert.rejects(
      resourceScope('codex', root, false, { subagents: [invalid] }, {}),
      /one existing file/,
    );
});

test('YAML grants cover a single array item without array resizing or implicit properties', () => {
  const config = '- config: {maxDepth: 0}\n- config: {maxDepth: 0}\n';
  const rule = { type: 'integer', min: 0, max: 1 };
  const fields = { '/0/config/maxDepth': rule };
  const check = (next: string) =>
    validateFields('cordis.patch.yml', fields, config, next);
  check(config.replace('0', '1'));
  for (const denied of [
    config.replace('0', '2'),
    config.replaceAll('0', '1'),
    config + config,
    config.slice(config.indexOf('\n')),
  ])
    assert.throws(() => check(denied));
  for (const pointer of [
    '/length',
    '/00/config/maxDepth',
    '/2/config/maxDepth',
    '/-1/config/maxDepth',
  ])
    assert.throws(() =>
      validateFields('cordis.patch.yml', { [pointer]: rule }, config),
    );
});
