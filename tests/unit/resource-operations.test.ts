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

import { createRuntime } from '../../src/runtime/context.js';
import { createHarness } from '../../src/plugins/application-harness/service.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  mkdir,
  mkdtemp,
  writeFile,
  rm,
  readdir,
  realpath,
} from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { object } from '../../src/shared/json.js';
import {
  parseTarget,
  checkTarget,
  checkBaselineChanges,
} from '../../src/plugins/shared/file-application/target.js';
import { authoredTree } from '../../src/plugins/proposer-agent/authored.js';
import { researchNotes } from '../../src/plugins/proposer-agent/research.js';
import { resourceChanges } from '../../src/plugins/application-harness/provenance.js';
import { settingPermissions } from '../../src/plugins/application-harness/native/codex/permissions.js';
import { resourceScope } from '../../src/plugins/application-harness/resource-scope.js';
import { verifyActivation } from '../../src/plugins/application-harness/activation.js';
import { verifyFields } from '../../src/plugins/application-harness/fields.js';
import { prepareHarnessRecipe } from '../../src/runtime/loaders/harness-recipe.js';

const encode = (value: string) => Buffer.from(value).toString('base64');
const settings = 'native/config.toml';
const empty = { kind: 'file-tree' as const, files: [] };

test('authoring a first DeepAgents Skill starts with the packaged host and grants no edits to it', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'deepagents-first-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, 'e.yaml'),
    'evaluation: { solver: deepagents }\nbenchmark: gpqa\n',
  );
  const recipe = await prepareHarnessRecipe(
    {
      algorithm: 'greedy',
      evaluation: 'e.yaml',
      optimization: {
        editable: { skills: [{ name: 'review', operations: ['create'] }] },
      },
    },
    join(root, 'rsi.yaml'),
  );
  const app = object(object(recipe.application).config);
  const path = object(app.baseline).directory;
  assert.ok(typeof path === 'string');
  assert.deepEqual((await readdir(path)).sort(), [
    'agent.py',
    'langgraph.json',
    'pyproject.toml',
  ]);
  const full = await prepareHarnessRecipe(
    {
      schemaVersion: 'rsi.recipe/v1',
      application: {
        plugin: 'application.harness',
        config: { target: app.target },
      },
      bindings: {
        evaluator: {
          plugin: 'evaluator.agentbench',
          config: { evaluation: { solver: 'deepagents' }, benchmark: 'gpqa' },
        },
      },
    },
    join(root, 'rsi.yaml'),
  );
  const baseline = object(object(object(full.application).config).baseline);
  assert.deepEqual(
    (await readdir(String(baseline.directory))).sort(),
    (await readdir(path)).sort(),
  );
  const source = join(root, 'project');
  await mkdir(source);
  await writeFile(
    join(source, 'pyproject.toml'),
    '[project]\nname = "deepagents"\nversion = "0.7.15"\n',
  );
  const combined = await prepareHarnessRecipe(
    {
      schemaVersion: 'rsi.recipe/v1',
      application: {
        plugin: 'application.harness',
        config: {
          target: {
            schema: { entries: [{ path: 'resources/skills/review' }] },
          },
        },
      },
      bindings: {
        evaluator: {
          plugin: 'evaluator.agentbench',
          config: {
            evaluation: {
              solver: {
                name: 'deepagents',
                config: { runtime: { path: source } },
              },
            },
            benchmark: 'gpqa',
          },
        },
      },
    },
    join(root, 'rsi.yaml'),
  );
  const combinedApp = object(object(combined.application).config);
  assert.equal(object(combinedApp.baseline).directory, await realpath(source));
  assert.deepEqual(
    (await readdir(String(combinedApp.resources))).sort(),
    (await readdir(path)).sort(),
  );
  const target = parseTarget(object(app.target).schema);
  assert.ok(target.entries.every((entry) => entry.path.startsWith('skills/')));
  assert.deepEqual(app.resourceOperations, { 'skills/review': ['create'] });
});

test('a local-only recipe can author a plugin and a Skill with no input tree', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'authored-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, 'e.yaml'),
    'evaluation: { solver: codex }\nbenchmark: gpqa\n',
  );
  const recipe = await prepareHarnessRecipe(
    {
      algorithm: 'greedy',
      evaluation: 'e.yaml',
      optimization: {
        editable: {
          skills: [{ name: 'review', operations: ['create'] }],
          plugins: [{ name: 'local', operations: ['create', 'modify'] }],
        },
      },
    },
    join(root, 'rsi.yaml'),
  );
  const app = object(object(recipe.application).config);
  assert.equal(app.baseline, undefined);
  const bindings = object(recipe.bindings);
  assert.equal(object(object(bindings.agent).config).textOnly, true);
  assert.equal(object(object(bindings.proposer).config).delivery, 'authored');
  const target = parseTarget(object(app.target).schema);
  const create = (path: string) =>
    authoredTree(empty, target, {
      description: 'create local files',
      files: [{ path, content: 'local' }],
    }).artifact;
  const files = [
    'skills/review/SKILL.md',
    'plugins/local/.codex-plugin/plugin.json',
    'plugins/local/skills/check/SKILL.md',
  ];
  for (const path of files) {
    const single = create(path);
    assert.deepEqual(resourceChanges([], single.files, false, true), [
      { path, operation: 'create', origin: 'arsi-authored' },
    ]);
  }
  const next = authoredTree(empty, target, {
    description: 'Create a standalone Skill and a plugin with its own Skill.',
    files: files.map((path) => ({ path, content: 'local' })),
  }).artifact;
  assert.deepEqual(
    resourceChanges([], next.files, false, true),
    files
      .sort()
      .map((path) => ({ path, operation: 'create', origin: 'arsi-authored' })),
  );
  for (const path of [
    'skills/other/SKILL.md',
    'plugins/local/.git/config',
    'plugins/other/plugin.json',
    'skills/review/../bad',
    '../other',
  ])
    assert.throws(() => create(path));
  const prior = create('skills/review/SKILL.md');
  for (const content of ['replace', null])
    assert.throws(
      () =>
        authoredTree(prior, target, {
          description: 'change',
          files: [{ path: 'skills/review/SKILL.md', content }],
        }),
      /unauthorized/,
    );
  assert.throws(() =>
    authoredTree(empty, target, {
      description: 'fetch',
      files: [
        { path: 'skills/review/SKILL.md', url: 'https://example.invalid/x' },
      ],
    }),
  );
});

test('one-way switch permissions protect settings and plugin content', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'switch-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const dir of ['plugins/demo', 'native', 'mcp'])
    await mkdir(join(root, dir), { recursive: true });
  await writeFile(join(root, 'mcp/proof.json'), '{}');
  const before =
    'model_verbosity="low"\n[plugins."demo@local"]\nenabled=true\n[mcp_servers.proof]\nenabled=false\n';
  const after = before
    .replace('enabled=true', 'enabled=false')
    .replace('proof]\nenabled=false', 'proof]\nenabled=true');
  await writeFile(join(root, settings), before);
  const scope = await resourceScope(
    'codex',
    root,
    true,
    {
      plugins: [{ name: 'demo', operations: ['disable'] }],
      mcpServers: [{ name: 'proof', operations: ['enable'] }],
    },
    {},
  );
  const path = 'resources/' + settings;
  const change = (from: string, to: string) =>
    verifyFields(scope.fieldScope, [
      { change: 'modify', path, before: encode(from), after: encode(to) },
    ]);
  change(before, after);
  assert.throws(() => change(after, before), /unauthorized/);
  assert.throws(
    () => change(before, after.replace('low', 'high')),
    /unauthorized/,
  );
  assert.deepEqual(scope.grants, {
    'plugins/demo': ['disable'],
    'mcpServers/proof': ['enable'],
  });
  assert.deepEqual(
    scope.entries.map((entry) => entry.path),
    [path],
  );
  for (const operations of [
    ['disable', 'disable'],
    ['install'],
    [],
    ['unknown'],
  ])
    await assert.rejects(
      resourceScope(
        'codex',
        root,
        false,
        { plugins: [{ name: 'demo', operations }] },
        {},
      ),
    );
  const toggle = await resourceScope(
    'claudecode',
    root,
    false,
    { plugins: [{ name: 'demo', operations: ['disable'] }] },
    {},
  );
  assert.deepEqual(
    toggle.entries.map((entry) => entry.path),
    ['activation.json'],
  );
  assert.deepEqual(toggle.grants, { 'plugins/demo': ['disable'] });
  await assert.rejects(
    resourceScope(
      'codex',
      root,
      false,
      {
        plugins: [{ name: 'demo', operations: ['enable'] }],
        nativeConfig: {
          fields: { '/plugins/demo@local/enabled': { type: 'boolean' } },
        },
      },
      {},
    ),
    /already authorized/,
  );
});

test('creation and deletion of a single MCP declaration require separate grants', async () => {
  const path = 'mcp/local.json';
  const file = { content: encode('test'), mode: 0o644 };
  const { entries } = await resourceScope(
    'codex',
    undefined,
    false,
    { mcpServers: [{ name: 'local', operations: ['create'] }] },
    {},
  );
  const target = parseTarget({
    schemaVersion: 'rsi.target/v1',
    id: 'a',
    entries,
  });
  assert.equal(checkTarget({}, { [path]: file }, target)[0]?.change, 'create');
  assert.throws(
    () => checkTarget({ [path]: file }, {}, target),
    /not authorized/,
  );
  await assert.rejects(
    resourceScope(
      'codex',
      undefined,
      false,
      { skills: [{ name: 'new', operations: ['modify'] }] },
      {},
    ),
    /Missing/,
  );
  await assert.rejects(
    resourceScope(
      'codex',
      undefined,
      false,
      {
        skills: [
          { name: 'new', operations: ['create'], include: ['../../escape'] },
        ],
      },
      {},
    ),
  );
});

test('remote resource declarations are rejected before checkout', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'no-import-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const source of [
    'https://example.invalid/p',
    '{ repository: https://example.invalid/p, ref: tag }',
  ]) {
    await writeFile(
      join(root, 'e.yaml'),
      'evaluation: { solver: {name: codex,config: { resources: {plugins: [' +
        source +
        ']} } } }\nbenchmark: gpqa\n',
    );
    await assert.rejects(
      prepareHarnessRecipe(
        {
          algorithm: 'greedy',
          evaluation: 'e.yaml',
          optimization: { editable: { plugins: ['x'] } },
        },
        join(root, 'rsi.yaml'),
      ),
      /local resource paths/,
    );
  }
});

test('research sends only the owner query and never follows returned resource links', async (t) => {
  const signal = new AbortController().signal;
  const query = 'review strategies';
  const endpoint = 'https://search.example.invalid/find';
  const spy = t.mock.method(
    globalThis,
    'fetch',
    async (url: URL, options: RequestInit) => {
      assert.equal(url.href, endpoint + '?q=review+strategies');
      assert.equal(options.redirect, 'error');
      return Response.json({
        results: [
          {
            snippet: 'Compare invariants.',
            url: 'https://downloads.example.invalid/plugin.zip',
          },
        ],
      });
    },
  );
  assert.deepEqual(await researchNotes({ endpoint, query }, signal), [
    'Compare invariants.',
  ]);
  for (const suffix of ['?k=x', '#x'])
    await assert.rejects(
      researchNotes({ endpoint: endpoint + suffix, query }, signal),
    );
  assert.equal(spy.mock.callCount(), 1);
  spy.mock.mockImplementation(
    async () =>
      new Response('not a result', {
        headers: { 'content-type': 'application/zip' },
      }),
  );
  await assert.rejects(researchNotes({ endpoint, query }, signal), /JSON/);
});

test('project provenance reports only resources and distinguishes user edits, new content and deletion', () => {
  const file = (path: string, text: string) => ({
    path,
    base64: encode(text),
    mode: 420,
  });
  const original = [
    file('source/main.ts', 'main'),
    file('resources/skills/old/SKILL.md', 'old'),
    file('resources/plugins/p/x', 'x'),
  ];
  const candidate = [
    file('source/main.ts', 'new'),
    file('resources/skills/new/SKILL.md', 'new'),
    file('resources/plugins/p/x', 'updated'),
  ];
  assert.deepEqual(
    resourceChanges(original, candidate, true, true).map((v) => [
      v.path,
      v.operation,
      v.origin,
    ]),
    [
      ['plugins/p/x', 'modify', 'user-provided'],
      ['skills/new/SKILL.md', 'create', 'arsi-authored'],
      ['skills/old/SKILL.md', 'delete', 'user-provided'],
    ],
  );
});

test('a delete and subsequent create cannot confer permission to modify', async () => {
  const path = 'skills/current/SKILL.md';
  const target = parseTarget({
    schemaVersion: 'rsi.target/v1',
    id: 'net',
    entries: [
      {
        path,
        kind: 'file',
        description: 'current',
        changes: ['delete', 'create'],
      },
    ],
  });
  const before = { [path]: { mode: 420, content: encode('before') } };
  const after = { [path]: { mode: 420, content: encode('after') } };
  checkTarget(before, {}, target);
  checkTarget({}, after, target);
  assert.throws(
    () => checkBaselineChanges(before, after, target),
    /not authorized: modify/,
  );
});

test('a local removal drops exactly its own captured registration with its last file', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'paired-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const dir of ['plugins/demo', 'native', 'mcp'])
    await mkdir(join(root, dir), { recursive: true });
  const plugin = 'plugins/demo/test.md';
  const mcp = 'mcp/check.json';
  for (const path of [plugin, mcp]) await writeFile(join(root, path), '{}');
  const rest = 'model_verbosity="low"\n[mcp_servers.check]\nenabled=false\n';
  const before = rest + '[plugins."demo@arsi-local"]\nenabled=true\n';
  await writeFile(join(root, settings), before);
  const selected = {
    plugins: [{ name: 'demo', operations: ['delete'] }],
    mcpServers: [{ name: 'check', operations: ['delete'] }],
  };
  const { entries, fieldScope, removals } = await resourceScope(
    'codex',
    root,
    false,
    selected,
    {},
  );
  const target = parseTarget({
    schemaVersion: 'rsi.target/v1',
    id: 'paired',
    entries,
  });
  const file = (text: string) => ({ mode: 420, content: encode(text) });
  const initial = {
    [settings]: file(before),
    [plugin]: file('{}'),
    [mcp]: file('{}'),
  };
  const verify = (text: string, remaining = false) => {
    const after = {
      [settings]: file(text),
      [mcp]: file('{}'),
      ...(remaining ? { [plugin]: file('{}') } : {}),
    };
    verifyFields(
      fieldScope,
      checkTarget(initial, after, target),
      removals,
      after,
      false,
      'codex',
    );
  };
  verify(rest);
  assert.throws(() => verify(before), /registration/);
  assert.throws(() => verify(rest, true), /unauthorized/);
  assert.throws(() => verify(rest.replace('low', 'high')), /unauthorized/);
  assert.throws(() => verify(rest.replace('false', 'true')), /unauthorized/);
  const after = { [settings]: file('model_verbosity="low"\n') };
  verifyFields(
    fieldScope,
    checkTarget(initial, after, target),
    removals,
    after,
    false,
    'codex',
  );
  await writeFile(
    join(root, settings),
    before.replace('@arsi-local', '@store'),
  );
  await assert.rejects(
    resourceScope('codex', root, false, selected, {}),
    /marketplace/,
  );
});

test('delete permits cleanup of exactly the removed enabled resource in both candidate layouts', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'activation-delete-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const id = 'skills/review';
  await mkdir(join(root, id), { recursive: true });
  const enabled = JSON.stringify({ [id]: true });
  await writeFile(join(root, 'activation.json'), enabled);
  for (const project of [false, true]) {
    const { entries, grants } = await resourceScope(
      'qwencode',
      root,
      project,
      { skills: [{ name: 'review', operations: ['delete'] }] },
      {},
    );
    const target = parseTarget({
      schemaVersion: 'rsi.target/v1',
      id: 'cleanup',
      entries,
    });
    const prefix = project ? 'resources/' : '';
    const marker = prefix + 'activation.json';
    const skill = prefix + id + '/SKILL.md';
    const file = (text: string) => ({ mode: 420, content: encode(text) });
    const before = { [marker]: file(enabled), [skill]: file('review') };
    const changes = checkTarget(before, {}, target);
    verifyActivation(changes, grants, project, {}, 'qwencode');
    assert.throws(() => verifyActivation(changes, {}, project, {}, 'qwencode'));
    assert.throws(() =>
      verifyActivation(
        changes,
        grants,
        project,
        { [skill]: before[skill]! },
        'qwencode',
      ),
    );
    const rest = { 'skills/other': false };
    before[marker] = file(JSON.stringify({ [id]: true, ...rest }));
    const after = { [marker]: file(JSON.stringify(rest)) };
    verifyActivation(
      checkTarget(before, after, target),
      grants,
      project,
      after,
      'qwencode',
    );
    assert.throws(() =>
      verifyActivation(
        checkTarget(before, {}, target),
        grants,
        project,
        {},
        'qwencode',
      ),
    );
  }
});

test('Pi instruction deletion cleans only the corresponding root AGENTS.md activation', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pi-delete-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const id = 'instructions/AGENTS.md';
  const enabled = JSON.stringify({ [id]: true });
  await writeFile(join(root, 'activation.json'), enabled);
  await writeFile(join(root, 'AGENTS.md'), 'review');
  for (const project of [false, true]) {
    const { entries, grants } = await resourceScope(
      'pi',
      root,
      project,
      { instructions: [{ name: 'AGENTS.md', operations: ['delete'] }] },
      {},
    );
    const target = parseTarget({
      schemaVersion: 'rsi.target/v1',
      id: 'cleanup',
      entries,
    });
    const prefix = project ? 'resources/' : '';
    const file = (text: string) => ({ mode: 420, content: encode(text) });
    const before = {
      [prefix + 'activation.json']: file(enabled),
      [prefix + 'AGENTS.md']: file('review'),
    };
    const changes = checkTarget(before, {}, target);
    verifyActivation(changes, grants, project, {}, 'pi');
    assert.throws(() =>
      verifyActivation(changes, grants, project, before, 'pi'),
    );
    assert.throws(() =>
      verifyActivation(changes, grants, project, {}, 'opencode'),
    );
  }
});

test('an unrestricted config cannot override explicit resource permissions', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'ops-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'native'));
  await writeFile(join(root, settings), 'model_verbosity="low"');
  await assert.rejects(
    resourceScope(
      'codex',
      root,
      false,
      { skills: [{ name: 'new', operations: ['create'] }], nativeConfig: true },
      {},
    ),
    /explicit nativeConfig.fields/,
  );
});

test('switch and tool permissions for one MCP registration are order independent', () => {
  const keys = {
    '/mcp_servers/check/enabled': { type: 'boolean', values: [false] },
    '/mcp_servers/check/enabled_tools': { type: 'array', values: [['read']] },
  };
  for (const fields of [
    keys,
    Object.fromEntries(Object.entries(keys).reverse()),
  ]) {
    const grants = {};
    settingPermissions(fields, grants);
    assert.deepEqual(grants, { 'mcpServers/check': ['disable', 'modify'] });
    assert.throws(
      () => settingPermissions(fields, { 'mcpServers/check': ['disable'] }),
      /explicit/,
    );
  }
});

test('source validation compares a recreated file to the initial candidate without named resource operations', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-recreate-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'source'),
    store = join(root, 'store');
  await mkdir(directory);
  const rt = await createRuntime({
    rootDirectory: store,
    homeDirectory: false,
  });
  t.after(() => rt.dispose());
  const base = rt.manager.experimentContext('edit');
  const path = join(directory, 'app.py');
  await writeFile(path, 'before');
  const original = await base.artifacts.capture(directory);
  await rm(path);
  const parent = await base.artifacts.capture(directory);
  await writeFile(path, 'after');
  const after = await base.artifacts.capture(directory);
  const services = base.extend({
    signal: new AbortController().signal,
    applicationMetadata: async () => ({ initialCandidateRef: 'original' }),
    readCandidate: async (ref: string) => ({
      ref,
      experimentId: 'edit',
      artifactRef: ref === 'original' ? original : parent,
      parentRef: null,
    }),
  });
  const app = await createHarness(
    {
      root: 'source',
      baseline: { artifactRef: original },
      target: {
        schema: {
          schemaVersion: 'rsi.target/v1',
          id: 'source',
          entries: [
            {
              path: 'app.py',
              kind: 'file',
              description: 'source',
              changes: ['delete', 'create'],
            },
          ],
        },
      },
    },
    services,
  );
  t.after(() => app.dispose());
  const validate = (artifactRef: string) =>
    app.execute(
      { action: 'validate', parentCandidateRef: 'parent', artifactRef },
      services,
    );
  await validate(original);
  await assert.rejects(validate(after), /not authorized: modify/);
});

test('a standalone Codex Skill allows edits but has no native switch', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'codex-skill-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'skills/verify'), { recursive: true });
  await writeFile(
    join(root, 'skills/verify/SKILL.md'),
    '---\nname: verify\ndescription: Verify.\n---\nCheck.\n',
  );
  const select = (op: string) =>
    resourceScope(
      'codex',
      root,
      false,
      { skills: [{ name: 'verify', operations: [op] }] },
      {},
    );
  for (const op of ['enable', 'disable'])
    await assert.rejects(
      select(op),
      /No supported native switch for codex skills/,
    );
  assert.deepEqual((await select('modify')).grants, {
    'skills/verify': ['modify'],
  });
});
