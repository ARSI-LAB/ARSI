import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  parseTarget,
  checkTarget,
  checkBaselineChanges,
} from '../../src/plugins/shared/file-application/target.js';
import { resourceChanges } from '../../src/plugins/application-harness/provenance.js';
import { settingPermissions } from '../../src/plugins/application-harness/native/codex/permissions.js';
import { resourceScope } from '../../src/plugins/application-harness/resource-scope.js';
import { verifyActivation } from '../../src/plugins/application-harness/activation.js';
import { verifyFields } from '../../src/plugins/application-harness/fields.js';

const encode = (value: string) => Buffer.from(value).toString('base64');
const settings = 'native/config.toml';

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
