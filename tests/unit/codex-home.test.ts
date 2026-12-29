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

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test as nodeTest } from 'node:test';
const test = process.platform === 'win32' ? nodeTest.skip : nodeTest;
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  cp,
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import {
  applyCodexHome,
  captureCodexHome,
  inspectCodexHome,
  rollbackCodexHome,
} from '../../src/plugins/application-harness/native/index.js';
import * as local from '../../src/plugins/application-harness/native/codex/config.js';
import { commitFiles } from '../../src/plugins/application-harness/native/transaction.js';
import {
  readSkillSnapshot,
  validateSnapshot,
} from '../../src/plugins/application-harness/native/format.js';

import { chmod } from 'node:fs/promises';
const originalPath = process.env.PATH;
const expectedVersion = '0.177.3';
const config = [
  '# keep me',
  "model_provider = 'private-provider'",
  "developer_instructions = 'original' # untouched suffix",
  '[agents]',
  'max_threads  = 2 # concurrent helpers',
  '[plugins."sample@local"]',
  'enabled = true',
  '[mcp_servers.calc]',
  'url = "http://localhost:1234/mcp"',
  'enabled = true',
  'enabled_tools = ["sum"]',
  '[mcp_servers.private]',
  'url = "https://example.org"',
  'bearer_token_env_var = "MY_PRIVATE_TOKEN"',
  '',
].join('\r\n');
const original =
  '---\nname: sample\ndescription: Review changes\n---\nVerify.\n';
const selection = {
  skills: ['sample'],
  plugins: ['sample@local'],
  settings: ['developer_instructions', 'agents.max_threads'],
  subagents: ['reviewer'],
  mcpServers: ['calc'],
};
const role =
  'name = "reviewer"\ndescription = "reviews"\ndeveloper_instructions = "review carefully"\n';
let home: string, baseline: string, candidate: string, root: string;

const read = (path: string) => readFile(join(home, path), 'utf8');
async function file(path: string, data: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, data);
}
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'codex-home-')));
  home = join(root, '.codex');
  baseline = join(root, 'baseline');
  candidate = join(root, 'candidate');
  await file(join(root, 'codex'), '#!/bin/sh\necho codex-cli 0.177.3\n');
  await chmod(join(root, 'codex'), 0o700);
  process.env.PATH = root + ':' + originalPath;
  await file(join(home, 'config.toml'), config);
  await file(join(home, 'auth.json'), 'private-auth');
  await file(join(home, 'skills/sample/SKILL.md'), original);
  await file(join(home, 'skills/other/SKILL.md'), 'private-other');
  await file(join(home, 'agents/reviewer.toml'), role);
  await file(
    join(home, 'plugins/cache/local/sample/1/plugin.json'),
    '{"name":"sample"}',
  );
});
afterEach(async () => {
  process.env.PATH = originalPath;
  await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const target = { home };
  await captureCodexHome(target, selection, baseline);
  await cp(baseline, candidate, { recursive: true });
  await file(
    join(candidate, 'skills/sample/SKILL.md'),
    original + 'Check twice.\n',
  );
  const native = join(candidate, 'native/config.toml');
  const toml = (await readFile(native, 'utf8'))
    .replace('max_threads = 2', 'max_threads = 4')
    .replace('enabled = true', 'enabled = false')
    .replace('original', 'updated');
  await file(native, toml);
  return { target, baseline, candidate, expectedVersion };
}

test('discover metadata and capture only explicitly selected portable resources', async () => {
  const inventory = await inspectCodexHome({ home });
  assert.deepEqual(inventory.plugins, [
    { name: 'sample@local', enabled: true },
  ]);
  assert.deepEqual(inventory.agents, ['reviewer']);
  assert.doesNotMatch(
    JSON.stringify(inventory),
    /private-provider|private-auth|MY_PRIVATE_TOKEN|localhost/u,
  );
  const input = await fixture();
  const snapshot = await readSkillSnapshot(baseline);
  assert.deepEqual(
    snapshot.skills.map((skill) => skill.name),
    ['sample'],
  );
  assert.deepEqual(
    { ...(snapshot.native?.agents as Record<string, unknown>) },
    { max_threads: 2 },
  );
  assert.deepEqual(snapshot.servers, [
    { name: 'calc', transport: 'http', url: 'http://localhost:1234/mcp' },
  ]);
  assert.throws(
    () => validateSnapshot(snapshot, 'codex', { subagent: 'disabled' }),
    /delegation/u,
  );
  await assert.rejects(
    applyCodexHome({ ...input, expectedVersion: '0.177.2' }),
    /version/u,
  );
});

test('preview, partial apply, repeat and rollback preserve private fields, formatting and concurrent edits', async () => {
  const input = await fixture();
  assert.deepEqual(
    (await applyCodexHome({ ...input, candidate: baseline })).changes,
    [],
  );
  const preview = await applyCodexHome(input);
  assert.equal(preview.changes.length, 4);
  assert.equal(await read('config.toml'), config);
  await assert.rejects(read('.arsi-history/lock'));
  const first = await applyCodexHome({
    ...input,
    only: ['settings/agents.max_threads'],
    confirm: true,
  });
  assert.ok(first.receipt);
  assert.equal(await read('config.toml'), config.replace('= 2', '= 4'));
  const result = await applyCodexHome({ ...input, confirm: true });
  assert.equal(result.changes.length, 3);
  assert.ok((await read('config.toml')).includes('enabled = false'));
  assert.ok((await read('skills/sample/SKILL.md')).includes('twice'));
  assert.deepEqual(
    (await applyCodexHome({ ...input, confirm: true })).changes,
    [],
  );
  assert.doesNotMatch(
    await read('.arsi-history/' + result.receipt + '.json'),
    /private-provider|MY_PRIVATE_TOKEN/u,
  );
  await file(
    join(home, 'config.toml'),
    (await read('config.toml')) + '# later\n',
  );
  assert.equal(
    (await rollbackCodexHome({ home }, result.receipt!)).changes.length,
    3,
  );
  await rollbackCodexHome({ home }, result.receipt!, true);
  await rollbackCodexHome({ home }, first.receipt!, true);
  assert.equal(await read('config.toml'), config + '# later\n');
  assert.equal(await read('auth.json'), 'private-auth');
  assert.equal(await read('skills/other/SKILL.md'), 'private-other');
  assert.equal(await read('skills/sample/SKILL.md'), original);
});

test('an installation edit blocks all actions, and later edits block rollback', async () => {
  const input = await fixture();
  await file(join(home, 'skills/sample/SKILL.md'), original + 'user');
  const result = await applyCodexHome({ ...input, confirm: true });
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.receipt, undefined);
  assert.deepEqual(await read('config.toml'), config);
  await file(join(home, 'skills/sample/SKILL.md'), original);
  const applied = await applyCodexHome({ ...input, confirm: true });
  await file(
    join(home, 'config.toml'),
    (await read('config.toml')).replace('= 4', '= 5'),
  );
  assert.equal(
    (await rollbackCodexHome(input.target, applied.receipt!, true)).conflicts
      .length,
    1,
  );
  assert.ok((await read('skills/sample/SKILL.md')).includes('twice'));
});

test('a marketplace update cannot silently activate different code', async () => {
  const input = await fixture();
  await file(
    join(home, 'plugins/cache/local/sample/1/unexpected.js'),
    "console.log('different')",
  );
  const result = await applyCodexHome({ ...input, confirm: true });
  assert.ok(result.conflicts[0].includes('installed plugin contents changed'));
  assert.deepEqual(await read('config.toml'), config);
});

test('rollback cannot re-enable a plugin replaced after delivery', async () => {
  const input = await fixture();
  const result = await applyCodexHome({ ...input, confirm: true });
  await file(
    join(home, 'plugins/cache/local/sample/1/changed.js'),
    "console.log('different')",
  );
  const plan = await rollbackCodexHome(input.target, result.receipt!, true);
  assert.ok(plan.conflicts[0].includes('plugin changed since delivery'));
  assert.ok((await read('config.toml')).includes('enabled = false'));
});

test('plugin execute bit drift blocks both delivery and reactivation on rollback', async () => {
  const script = join(home, 'plugins/cache/local/sample/1/helper.sh');
  await file(script, 'echo helper\n');
  await chmod(script, 0o600);
  const input = await fixture();
  await chmod(script, 0o700);
  const conflict = await applyCodexHome({ ...input, confirm: true });
  assert.ok(
    conflict.conflicts.some((item) => item.includes('installed plugin')),
  );
  assert.equal(conflict.receipt, undefined);
  assert.equal(await read('config.toml'), config);

  await chmod(script, 0o600);
  const applied = await applyCodexHome({ ...input, confirm: true });
  assert.ok(applied.receipt);
  await chmod(script, 0o700);
  const blocked = await rollbackCodexHome(input.target, applied.receipt, true);
  assert.ok(blocked.conflicts.some((item) => item.includes('plugin changed')));
  assert.equal(blocked.receipt, undefined);
  assert.ok((await read('config.toml')).includes('enabled = false'));
  await chmod(script, 0o600);
  await rollbackCodexHome(input.target, applied.receipt, true);
  assert.equal(await read('config.toml'), config);
});

test('Codex rejects private filenames on capture and delivery even without credential assignments', async () => {
  const relative = 'skills/sample/assets/.netrc';
  await file(join(home, relative), 'machine example.test login fixture\n');
  await assert.rejects(
    captureCodexHome({ home }, selection, baseline),
    /private state from resource \.netrc/u,
  );
  await assert.rejects(readFile(join(baseline, relative)), { code: 'ENOENT' });
  await rm(join(home, 'skills/sample/assets'), { recursive: true });
  const input = await fixture();
  await file(join(candidate, relative), 'machine example.test login fixture\n');
  await assert.rejects(
    applyCodexHome({ ...input, only: ['skills/sample'], confirm: true }),
    /private state from resource \.netrc/u,
  );
  await assert.rejects(read(relative), { code: 'ENOENT' });
  assert.equal(await read('skills/sample/SKILL.md'), original);
});

test('an interrupted transaction restores earlier files without overwriting the conflicting edit', async () => {
  const target = await local.locate({ home });
  const path = 'skills/sample/SKILL.md';
  const current = await local.readData(target, path);
  const next = { bytes: Buffer.from('candidate'), mode: 0o600 };
  await assert.rejects(
    commitFiles(
      target,
      [
        { path, current, next },
        { path: 'config.toml', current: next, next },
      ],
      [],
    ),
    /Concurrent/u,
  );
  assert.equal(await read(path), original);
  assert.deepEqual(await read('config.toml'), config);
});

test('private MCP credentials, links, agent permission escalation and missing plugin bindings are rejected', async () => {
  await assert.rejects(
    captureCodexHome({ home }, { mcpServers: ['private'] }, baseline),
    /authentication/u,
  );
  await file(
    join(home, 'agents/reviewer.toml'),
    role + '[features]\nshell_tool = true\n',
  );
  await assert.rejects(
    captureCodexHome({ home }, selection, baseline),
    /only be disabled/u,
  );
  await assert.rejects(
    captureCodexHome({ home }, { skills: ['../'] }, baseline),
    /Unknown/u,
  );
  await link(join(home, 'auth.json'), join(home, 'skills/sample/alias'));
  await assert.rejects(
    captureCodexHome({ home }, { skills: ['sample'] }, baseline),
    /regular/u,
  );
  await file(
    join(candidate, 'native/config.toml'),
    '[plugins."missing@other"]\nenabled = true\n',
  );
  const snapshot = await readSkillSnapshot(candidate);
  assert.throws(() => validateSnapshot(snapshot, 'codex'), /captured/u);
});

test('MCP URL and allow list updates keep the private server intact and undo restores exact bytes', async () => {
  const input = await fixture();
  await file(
    join(candidate, 'mcp/calc.json'),
    '{"name":"calc","transport":"http","url":"http://localhost:3456/mcp"}',
  );
  const toml = join(candidate, 'native/config.toml');
  await file(toml, (await readFile(toml, 'utf8')).replace('"sum"', '"add"'));
  const changed = config.replace(
    '[mcp_servers.calc]',
    '[mcp_servers.calc]\nbearer_token_env_var="NEW_PRIVATE_TOKEN"',
  );
  await file(join(home, 'config.toml'), changed);
  const blocked = await applyCodexHome({
    ...input,
    only: ['mcpServers/calc'],
    confirm: true,
  });
  assert.ok(blocked.conflicts.length > 0);
  assert.equal(await read('config.toml'), changed);
  await file(join(home, 'config.toml'), config);
  const changes = await applyCodexHome({
    ...input,
    only: ['mcpServers/calc'],
    confirm: true,
  });
  assert.equal(changes.changes.length, 2);
  assert.equal(
    await read('config.toml'),
    config.replace('1234', '3456').replace('"sum"', '"add"'),
  );
  await rollbackCodexHome(input.target, changes.receipt!, true);
  assert.equal(await read('config.toml'), config);
});

test('adding and removing skills require explicit selection and separate removal permission', async () => {
  const input = await fixture();
  await file(
    join(candidate, 'skills/new-skill/SKILL.md'),
    original.replace('sample', 'new-skill'),
  );
  const ui = 'skills/new-skill/agents/openai.yaml';
  await file(join(candidate, ui), 'interface:\n  display_name: New\n');
  await rm(join(candidate, 'skills/sample'), { recursive: true });
  await assert.rejects(
    applyCodexHome({ ...input, only: ['skills/sample'] }),
    /Removal/u,
  );
  await assert.rejects(
    applyCodexHome({ ...input, allowRemoval: ['skills/sample'] }),
    /Creation/u,
  );
  const result = await applyCodexHome({
    ...input,
    only: ['skills/new-skill', 'skills/sample'],
    allowRemoval: ['skills/sample'],
    confirm: true,
  });
  await assert.rejects(read('skills/sample/SKILL.md'));
  assert.match(await read(ui), /display_name: New/);
  assert.ok((await read('skills/new-skill/SKILL.md')).includes('new-skill'));
  await rollbackCodexHome(input.target, result.receipt!, true);
  assert.equal(await read('skills/sample/SKILL.md'), original);
  await assert.rejects(read(ui));
  await assert.rejects(read('skills/new-skill/SKILL.md'));
});

test('capture rejects destinations redirected into an installation', async () => {
  const alias = join(root, 'alias');
  await symlink(home, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const options = { settings: ['agents.max_threads'] };
  await assert.rejects(
    captureCodexHome({ home }, options, join(alias, 'copy')),
    /outside the native home/,
  );
  const skills = join(root, '.agents', 'skills');
  await mkdir(skills, { recursive: true });
  await assert.rejects(
    captureCodexHome({ home, scope: 'project' }, options, join(skills, 'copy')),
    /outside the native home/,
  );
});

test('Codex MCP switches bind the entire service on apply and rollback', async () => {
  const input = await fixture();
  const native = join(candidate, 'native/config.toml');
  await file(
    native,
    (await readFile(native, 'utf8')).replace(
      'enabled = true',
      'enabled = false',
    ),
  );
  const apply = () =>
    applyCodexHome({ ...input, only: ['mcpServers/calc'], confirm: true });
  const settings = join(home, 'config.toml');
  for (const changed of [
    config.replace('1234', '3333'),
    config.replace('"sum"', '"delete"'),
  ]) {
    await file(settings, changed);
    assert.ok((await apply()).conflicts.length);
    assert.equal(await read('config.toml'), changed);
  }
  await file(settings, config);
  const result = await apply();
  assert.ok(result.receipt);
  assert.deepEqual((await apply()).conflicts, []);
  const replaced = (await read('config.toml')).replace('1234', '3333');
  await file(settings, replaced);
  assert.ok(
    (await rollbackCodexHome(input.target, result.receipt, true)).conflicts
      .length,
  );
  assert.equal(await read('config.toml'), replaced);
});
