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

import { nativeHome, put } from '../helpers/native-home.js';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmod,
  cp,
  mkdir,
  readFile,
  readdir,
  rename,
  rmdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parse } from 'smol-toml';
import {
  applyCodexHome,
  applyNativeHome,
  captureCodexHome,
  inspectCodexHome,
  inspectNativeHome,
  rollbackNativeHome,
  rollbackCodexHome,
} from '../../src/plugins/application-harness/native/index.js';
import { settingPermissions } from '../../src/plugins/application-harness/native/permissions.js';
import { deliveryGrants } from '../../src/plugins/application-harness/operations.js';
import { resourceScope } from '../../src/plugins/application-harness/resource-scope.js';

const codex = process.platform === 'win32' ? test.skip : test;
const endpoint = 'http://127.0.0.1:9447/audit';
const device = 'mcpServers/audit';
const mcp = JSON.stringify({ name: 'audit', transport: 'http', url: endpoint });
const plugin = 'plugins/fresh';
const skill = 'skills/review';
const body =
  '---\nname: review\ndescription: Inspect\n---\nReview this change.\n';
const manifest = JSON.stringify({ name: 'fresh', version: '1.0.0' });

codex(
  'partial local plugin data and existing skill scripts block adoption of a newly authored package',
  async (t) => {
    const input = await setup(t);
    const { target, candidate } = input;
    const pkg = 'plugins/fresh/.codex-plugin/plugin.json';
    await put(join(candidate, pkg), manifest);
    await put(join(candidate, 'skills/review/SKILL.md'), body);
    const options = {
      ...input,
      only: [skill, plugin],
      confirm: true,
      operations: { [skill]: ['create'], [plugin]: ['create'] } as const,
    };
    const script = join(target.home, skill, 'scripts/unselected.sh');
    await put(script, 'echo private');
    const installed = join(
      target.home,
      'plugins/cache/arsi-local/fresh/1.0.0/.codex-plugin/plugin.json',
    );
    await put(installed, manifest);
    const blocked = await applyCodexHome(options);
    assert.ok(blocked.conflicts.some((item) => item.includes('skill')));
    assert.equal(blocked.receipt, undefined);
    await rm(script);
    assert.ok(
      (await applyCodexHome(options)).conflicts.some((item) =>
        item.includes('partial'),
      ),
    );
    await assert.rejects(readFile(join(target.home, 'config.toml')), {
      code: 'ENOENT',
    });
    await rm(installed);
    const result = await applyCodexHome(options);
    assert.ok(result.receipt);
    await put(script, 'echo user');
    const changed = await rollbackCodexHome(target, result.receipt, true);
    assert.ok(changed.conflicts.length);
    assert.equal(await readFile(installed, 'utf8'), manifest);
    assert.equal(await readFile(script, 'utf8'), 'echo user');
  },
);

codex(
  'Codex refuses removal of a server carrying new credentials and restores an explicit tool list',
  async (t) => {
    const input = await setup(t);
    const { target, candidate, baseline } = input;
    const path = join(target.home, 'config.toml');
    const text =
      '# retained\r\n[mcp_servers.audit]\r\nurl = "' +
      endpoint +
      '"\r\nenabled = false\r\nenabled_tools = ["safe"]\r\n[agents]\r\nmax_threads=2\r\n';
    await put(path, text);
    await put(join(baseline, 'mcp/audit.json'), mcp);
    await put(
      join(baseline, 'native/config.toml'),
      '[mcp_servers.audit]\nenabled=false\nenabled_tools=["safe"]\n',
    );
    const options = {
      ...input,
      candidate,
      only: [device],
      confirm: true,
      operations: { [device]: ['delete'] } as const,
      allowRemoval: [device],
    };
    await put(
      path,
      text.replace('[agents]', 'bearer_token_env_var="PRIVATE"\n[agents]'),
    );
    assert.ok((await applyCodexHome(options)).conflicts.length);
    await put(path, text);
    const result = await applyCodexHome(options);
    assert.ok(result.receipt);
    assert.equal(
      await readFile(path, 'utf8'),
      '# retained\r\n[agents]\r\nmax_threads=2\r\n',
    );
    await rollbackCodexHome(target, result.receipt, true);
    assert.equal(await readFile(path, 'utf8'), text);
  },
);

async function setup(t: TestContext) {
  const { root, home, baseline, candidate } = await nativeHome(t);
  for (const dir of [home, baseline, candidate]) await mkdir(dir);
  const executable = join(root, 'codex');
  if (process.platform !== 'win32') {
    await writeFile(executable, '#!/bin/sh\necho codex-cli 0.177.3\n');
    await chmod(executable, 0o700);
  }
  return {
    target: { home, executable },
    expectedVersion: '0.177.3',
    baseline,
    candidate,
  };
}

codex(
  'Codex rejects installed version edits before preview or write and permits explicit removal',
  async (t) => {
    const input = await setup(t);
    const { target, candidate } = input;
    const file = '.codex-plugin/plugin.json';
    await put(join(candidate, plugin, file), manifest);
    await put(join(candidate, plugin, skill, 'SKILL.md'), body);
    const opts = {
      ...input,
      only: [plugin],
      operations: { [plugin]: ['create'] } as const,
      confirm: true,
    };
    assert.ok((await applyCodexHome(opts)).receipt);
    const snapshot = join(dirname(candidate), 'snapshot');
    const edit = join(dirname(candidate), 'edit');
    await captureCodexHome(target, { plugins: ['fresh@arsi-local'] }, snapshot);
    await cp(snapshot, edit, { recursive: true });
    await put(join(edit, plugin, file), manifest.replace('1.0.0', '2.0.0'));
    for (const confirm of [false, true]) {
      await assert.rejects(
        applyCodexHome({
          ...opts,
          baseline: snapshot,
          candidate: edit,
          confirm,
          operations: { [plugin]: ['modify'] },
        }),
        /Cannot modify an installed plugin version/,
      );
      assert.equal(
        await readFile(
          join(target.home, 'plugins/cache/arsi-local/fresh/1.0.0', file),
          'utf8',
        ),
        manifest,
      );
    }
    assert.ok(
      (
        await applyCodexHome({
          ...opts,
          baseline: snapshot,
          candidate: input.baseline,
          operations: { [plugin]: ['delete'] },
          allowRemoval: [plugin],
        })
      ).receipt,
    );
  },
);

codex(
  'Codex rolls back nested additions before the original local plugin install',
  async (t) => {
    const input = await setup(t);
    const { target, candidate } = input;
    await put(join(candidate, plugin, '.codex-plugin/plugin.json'), manifest);
    await put(join(candidate, plugin, skill, 'SKILL.md'), body);
    const install = {
      ...input,
      only: [plugin],
      operations: { [plugin]: ['create'] } as const,
      confirm: true,
    };
    const first = await applyCodexHome(install);
    assert.ok(first.receipt);
    const snapshot = join(dirname(candidate), 'snapshot');
    const edit = join(dirname(candidate), 'edited');
    await captureCodexHome(target, { plugins: ['fresh@arsi-local'] }, snapshot);
    await cp(snapshot, edit, { recursive: true });
    await put(
      join(edit, plugin, 'skills/check/SKILL.md'),
      body.replace('review', 'check'),
    );
    const second = await applyCodexHome({
      ...install,
      baseline: snapshot,
      candidate: edit,
    });
    assert.ok(second.receipt);
    const dir = join(target.home, 'plugins/cache/arsi-local/fresh/1.0.0');
    assert.ok((await rollbackCodexHome(target, second.receipt, true)).receipt);
    assert.deepEqual(await readdir(join(dir, 'skills')), ['review']);
    await mkdir(join(dir, 'user-owned'));
    assert.ok(
      (await rollbackCodexHome(target, first.receipt, false)).conflicts.length,
    );
    assert.equal(
      (await rollbackCodexHome(target, first.receipt, true)).receipt,
      undefined,
    );
    assert.deepEqual(await readdir(join(dir, 'user-owned')), []);
    await rmdir(join(dir, 'user-owned'));
    const saved = join(dirname(candidate), 'saved');
    await rename(join(dir, 'skills'), saved);
    await cp(saved, join(dir, 'skills'), { recursive: true });
    const replaced = await rollbackCodexHome(target, first.receipt, true);
    assert.ok(
      replaced.conflicts.some((reason) =>
        reason.includes('directory replaced'),
      ),
    );
    assert.equal(await readFile(join(dir, skill, 'SKILL.md'), 'utf8'), body);
    await rm(join(dir, 'skills'), { recursive: true });
    await rename(saved, join(dir, 'skills'));
    assert.ok((await rollbackCodexHome(target, first.receipt, true)).receipt);
    await assert.rejects(readdir(dir), { code: 'ENOENT' });
  },
);

codex(
  'Codex installs only selected local additions from an empty snapshot and reverts all registrations',
  async (t) => {
    const input = await setup(t);
    const { target, candidate } = input;
    await put(
      join(candidate, 'plugins/fresh/.codex-plugin/plugin.json'),
      manifest,
    );
    await put(join(candidate, 'plugins/fresh/skills/review/SKILL.md'), body);
    await put(join(candidate, 'skills/review/SKILL.md'), body);
    await put(join(candidate, 'mcp/audit.json'), mcp);
    const only = [plugin, skill, device];
    const options = {
      ...input,
      only,
      operations: {
        [skill]: ['create'],
        [plugin]: ['create'],
        [device]: ['create'],
      } as const,
    };
    await assert.rejects(
      applyCodexHome({
        ...options,
        operations: { [plugin]: ['create'], [device]: ['create'] },
      }),
      /Unauthorized/,
    );
    await assert.rejects(applyCodexHome({ ...input, only }), /authorization/);
    const preview = await applyCodexHome(options);
    assert.equal(preview.changes.length, 5);
    assert.ok(preview.changes.every((c) => c.operation === 'create'));
    const config = join(target.home, 'config.toml');
    await assert.rejects(readFile(config), { code: 'ENOENT' });
    const applied = await applyCodexHome({ ...options, confirm: true });
    assert.ok(applied.receipt);
    const inventory = await inspectCodexHome(target);
    assert.deepEqual(inventory.plugins, [
      { name: 'fresh@arsi-local', enabled: true },
    ]);
    assert.deepEqual(inventory.mcpServers, ['audit']);
    assert.deepEqual(inventory.skills, ['review']);
    assert.deepEqual(
      (await applyCodexHome({ ...options, confirm: true })).changes,
      [],
    );
    const text = await readFile(config, 'utf8');
    assert.deepEqual(structuredClone(parse(text)), {
      plugins: { 'fresh@arsi-local': { enabled: true } },
      mcp_servers: { audit: { url: endpoint } },
    });
    const captured = join(dirname(candidate), 'snapshot');
    await captureCodexHome(
      target,
      {
        skills: ['review'],
        plugins: ['fresh@arsi-local'],
        mcpServers: ['audit'],
      },
      captured,
    );
    const remove = {
      ...options,
      baseline: captured,
      candidate: input.baseline,
      operations: {
        [plugin]: ['delete'],
        [device]: ['delete'],
        [skill]: ['delete'],
      } as const,
      confirm: true,
    };
    await assert.rejects(applyCodexHome(remove), /Removal/);
    const deleted = await applyCodexHome({ ...remove, allowRemoval: only });
    assert.ok(deleted.receipt);
    assert.ok(deleted.changes.every((c) => c.operation === 'delete'));
    assert.deepEqual((await inspectCodexHome(target)).skills, []);
    assert.deepEqual((await inspectCodexHome(target)).plugins, []);
    const cache = join(target.home, 'plugins/cache/arsi-local/fresh');
    assert.deepEqual(await readdir(cache), []);
    const upgrade = join(dirname(candidate), 'next');
    await put(
      join(upgrade, plugin, '.codex-plugin/plugin.json'),
      manifest.replace('1.0.0', '1.1.0'),
    );
    const newer = await applyCodexHome({
      ...options,
      candidate: upgrade,
      only: [plugin],
      operations: { [plugin]: ['create'] },
      confirm: true,
    });
    assert.ok(newer.receipt);
    assert.deepEqual(await readdir(cache), ['1.1.0']);
    assert.ok((await rollbackCodexHome(target, newer.receipt, true)).receipt);
    assert.ok((await rollbackCodexHome(target, deleted.receipt, true)).receipt);
    assert.equal(await readFile(config, 'utf8'), text);
    const manifestPath = join(
      target.home,
      'plugins/cache/arsi-local/fresh/1.0.0/.codex-plugin/plugin.json',
    );
    assert.equal(await readFile(manifestPath, 'utf8'), manifest);
    await rollbackCodexHome(target, applied.receipt, true);
    await assert.rejects(readFile(config), { code: 'ENOENT' });
    await assert.rejects(readFile(manifestPath), { code: 'ENOENT' });
    const versionDir = dirname(dirname(manifestPath));
    await assert.rejects(readdir(versionDir), { code: 'ENOENT' });
    assert.deepEqual(
      (await rollbackCodexHome(target, applied.receipt, true)).changes,
      [],
    );
    await put(
      join(candidate, 'plugins/fresh/.codex-plugin/plugin.json'),
      manifest.replace('1.0.0', '1.1.0'),
    );
    await put(manifestPath, manifest);
    await assert.rejects(
      applyCodexHome(options),
      /Unexpected Codex cache version/,
    );
    await rm(manifestPath);
    await assert.rejects(
      applyCodexHome(options),
      /Unexpected Codex cache version/,
    );
    await rmdir(dirname(manifestPath));
    await rmdir(versionDir);
    const upgraded = await applyCodexHome({ ...options, confirm: true });
    assert.ok(upgraded.receipt);
    await captureCodexHome(
      target,
      { plugins: ['fresh@arsi-local'] },
      join(dirname(candidate), 'upgraded'),
    );
    assert.equal(
      await readFile(manifestPath.replace('1.0.0', '1.1.0'), 'utf8'),
      manifest.replace('1.0.0', '1.1.0'),
    );
    const foreign = join(versionDir.replace('1.0.0', '1.1.0'), 'user-file');
    await put(foreign, 'local');
    const conflict = await rollbackCodexHome(target, upgraded.receipt, true);
    assert.ok(conflict.conflicts.length);
    assert.equal(await readFile(foreign, 'utf8'), 'local');
    await rm(foreign);
    await rollbackCodexHome(target, upgraded.receipt, true);
    await assert.rejects(readdir(versionDir.replace('1.0.0', '1.1.0')), {
      code: 'ENOENT',
    });
    await put(
      join(candidate, 'plugins/fresh/.codex-plugin/plugin.json'),
      manifest,
    );
    await mkdir(versionDir);
    const lower = await applyCodexHome({ ...options, confirm: true });
    assert.ok(lower.receipt);
    assert.equal(await readFile(manifestPath, 'utf8'), manifest);
    await rollbackCodexHome(target, lower.receipt, true);
    assert.deepEqual(await readdir(versionDir), []);
  },
);

codex(
  'Codex blocks disabling via modify, refuses another market and preserves unselected plugin controls',
  async (t) => {
    const input = await setup(t);
    const { target, candidate } = input;
    const config = join(target.home, 'config.toml');
    const table = '[plugins."fresh@local"]\nenabled = true\n';
    const control = '[plugins."other@local"]\nenabled = false\n';
    await put(config, control + table);
    await put(
      join(
        target.home,
        'plugins/cache/local/fresh/1.0.0/.codex-plugin/plugin.json',
      ),
      manifest,
    );
    const captured = join(dirname(candidate), 'captured');
    await captureCodexHome(target, { plugins: ['fresh@local'] }, captured);
    await put(
      join(candidate, 'plugins/fresh/.codex-plugin/plugin.json'),
      manifest,
    );
    const creation = { ...input, only: [plugin], confirm: true };
    await assert.rejects(
      applyCodexHome({ ...creation, operations: { [plugin]: ['create'] } }),
      /Ambiguous/,
    );
    await put(
      join(candidate, 'native/config.toml'),
      table.replace('true', 'false'),
    );
    const selection = { ...creation, baseline: captured };
    await assert.rejects(
      applyCodexHome({ ...selection, operations: { [plugin]: ['modify'] } }),
      /Unauthorized native operation disable/,
    );
    const applied = await applyCodexHome({
      ...selection,
      operations: { [plugin]: ['disable'] },
    });
    assert.ok(applied.receipt);
    assert.equal(applied.changes[0]?.operation, 'disable');
    assert.equal(
      await readFile(config, 'utf8'),
      control + table.replace('true', 'false'),
    );
    const rollback = await rollbackCodexHome(target, applied.receipt, true);
    assert.equal(rollback.changes[0]?.operation, 'enable');
    assert.equal(await readFile(config, 'utf8'), control + table);
  },
);

for (const [solver, path] of [
  ['qwencode', 'settings.json'],
  ['claudecode', '.mcp.json'],
  ['opencode', 'opencode.json'],
  ['trae', 'traecli.toml'],
  ['custom', 'mcp.json'],
] as const) {
  test(
    solver +
      ' registers an HTTP server without touching private neighbours and rolls back exact bytes',
    async (t) => {
      const {
        target: { home },
        baseline,
        candidate,
      } = await setup(t);
      const target = { home, solver };
      const config = join(home, path);
      const key = solver === 'opencode' ? 'mcp' : 'mcpServers';
      const original = path.endsWith('.toml')
        ? '[mcp_servers.private]\r\ncommand="private-tool"'
        : '{ "' +
          key +
          '" : { "private" : {"command":"private-tool"} }, "mode":3 }';
      await put(config, original);
      await put(join(candidate, 'mcp/audit.json'), mcp);
      const options = {
        target,
        baseline,
        candidate,
        only: [device],
        operations: { [device]: ['create'] } as const,
        confirm: true,
      };
      const applied = await applyNativeHome(options);
      assert.ok(applied.receipt);
      assert.doesNotMatch(
        await readFile(
          join(home, '.arsi-history', applied.receipt + '.json'),
          'utf8',
        ),
        /private-tool/,
      );
      const text = await readFile(config, 'utf8');
      assert.match(text, /private-tool/);
      assert.ok((await inspectNativeHome(target)).resources.includes(device));
      assert.deepEqual((await applyNativeHome(options)).changes, []);
      const removal = await applyNativeHome({
        ...options,
        candidate: baseline,
        baseline: candidate,
        operations: { [device]: ['delete'] },
        allowRemoval: [device],
      });
      assert.ok(removal.receipt);
      assert.ok(!(await inspectNativeHome(target)).resources.includes(device));
      await rollbackNativeHome(target, removal.receipt, true);
      assert.equal(await readFile(config, 'utf8'), text);
      await rollbackNativeHome(target, applied.receipt, true);
      assert.equal(await readFile(config, 'utf8'), original);
    },
  );
}

test('new registrations block private names and preserve unrelated concurrent fields', async (t) => {
  const {
    target: { home },
    baseline,
    candidate,
  } = await setup(t);
  const target = { home, solver: 'custom' };
  const config = join(home, 'mcp.json');
  const privateEntry = JSON.stringify({
    mcpServers: {
      audit: { url: endpoint, headers: { Authorization: 'secret-marker' } },
    },
  });
  await put(config, privateEntry);
  await put(join(candidate, 'mcp/audit.json'), mcp);
  const options = {
    target,
    baseline,
    candidate,
    only: [device],
    operations: { [device]: ['create'] } as const,
    confirm: true,
  };
  assert.ok((await applyNativeHome(options)).conflicts.length);
  assert.equal(await readFile(config, 'utf8'), privateEntry);
  await put(config, '{"mode":1}');
  const applied = await applyNativeHome(options);
  assert.ok(applied.receipt);
  await put(
    config,
    (await readFile(config, 'utf8')).replace('"mode":1', '"mode":25'),
  );
  await rollbackNativeHome(target, applied.receipt, true);
  assert.equal(await readFile(config, 'utf8'), '{"mode":25}');
});

test('mixed grants restrict native settings to the installed profile and exact fields', () => {
  for (const [solver, key] of [
    ['claudecode', 'alwaysThinkingEnabled'],
    ['custom', 'reviewMode'],
    ['simpleagent', 'quietStartup'],
    ['pi', 'defaultThinkingLevel'],
  ] as const) {
    const grants: Record<string, string[]> = { [skill]: ['create'] };
    const fields = { ['/' + key]: {} };
    for (const path of ['/' + key + '/child', '/private', '/other/' + key]) {
      assert.throws(() =>
        settingPermissions(solver, { ...fields, [path]: {} }, grants),
      );
      assert.deepEqual(grants, { [skill]: ['create'] });
    }
    assert.throws(() =>
      settingPermissions(solver, fields, {
        ['settings/' + key]: ['delete'],
      }),
    );
    settingPermissions(solver, fields, grants);
    assert.deepEqual(grants, {
      [skill]: ['create'],
      ['settings/' + key]: ['modify'],
    });
  }
});

test('Pi setting grants coexist with a Skill creation grant without authorizing other settings', async (t) => {
  const {
    target: { home },
    baseline,
    candidate,
  } = await setup(t);
  const target = { home, solver: 'pi' };
  const path = 'settings.json';
  const original = '{"defaultThinkingLevel":"low","quietStartup":false}';
  await put(join(home, path), original);
  await put(join(baseline, path), original);
  const { grants } = await resourceScope(
    'pi',
    baseline,
    true,
    {
      skills: [{ name: 'review', operations: ['create'] }],
      nativeConfig: { fields: { '/defaultThinkingLevel': { type: 'string' } } },
    },
    {},
  );
  assert.deepEqual(grants, {
    [skill]: ['create'],
    'settings/defaultThinkingLevel': ['modify'],
  });
  const input = {
    target,
    baseline,
    candidate,
    operations: deliveryGrants(grants),
    confirm: true,
  };
  const selected = original.replace('low', 'high');
  await put(join(candidate, path), selected.replace('false', 'true'));
  await assert.rejects(applyNativeHome(input), /Unauthorized.*quietStartup/);
  assert.equal(await readFile(join(home, path), 'utf8'), original);
  await put(join(candidate, path), selected);
  const plan = await applyNativeHome(input);
  assert.ok(plan.receipt);
  assert.equal(await readFile(join(home, path), 'utf8'), selected);
  await rollbackNativeHome(target, plan.receipt, true);
  assert.equal(await readFile(join(home, path), 'utf8'), original);
});

test('DSH setting grants follow selected Cordis rows by server name across different profile offsets', async (t) => {
  const {
    target: { home },
    baseline,
    candidate,
  } = await setup(t);
  const target = { home, solver: 'dsh' };
  const path = 'cordis.patch.yml';
  const settings = [
    '- id: subagent',
    '  config: { maxDepth: 0 }',
    '- insert:',
    '    - id: audit-client',
    "      name: '@deepseek-ai/dsh-mcp-client'",
    '      config:',
    '        serverName: audit',
    '        transport: streamable-http',
    '        url: ' + endpoint,
    '',
  ].join('\n');
  const original = '- id: unselected\n' + settings;
  await put(join(home, path), original);
  await put(join(baseline, path), settings);
  await put(
    join(candidate, path),
    settings
      .replace('maxDepth: 0', 'maxDepth: 1')
      .replace(endpoint, endpoint + '/v2'),
  );
  const fields = {
    '/0/config/maxDepth': { type: 'integer' },
    '/1/insert/0/config/url': { type: 'string' },
  };
  assert.throws(() => settingPermissions('dsh', fields, {}));
  assert.throws(() =>
    settingPermissions(
      'dsh',
      { '/1/insert/0/config/serverName': { type: 'string' } },
      {},
      settings,
    ),
  );
  const { grants } = await resourceScope(
    'dsh',
    baseline,
    false,
    {
      nativeConfig: { fields },
      skills: [{ name: 'review', operations: ['create'] }],
    },
    {},
  );
  assert.deepEqual(grants, {
    [skill]: ['create'],
    'settings/maxDepth': ['modify'],
    [device]: ['modify'],
  });
  const plan = await applyNativeHome({
    target,
    baseline,
    candidate,
    operations: deliveryGrants(grants),
    confirm: true,
  });
  assert.ok(plan.receipt);
  assert.equal(plan.changes.length, 2);
  const applied = await readFile(join(home, path), 'utf8');
  assert.match(applied, /maxDepth: 1/);
  assert.ok(applied.includes(endpoint + '/v2'));
  await rollbackNativeHome(target, plan.receipt, true);
  assert.equal(await readFile(join(home, path), 'utf8'), original);
});

test('delivery reuses the project destination without a capture and refuses a mismatched release', async (t) => {
  const { root, home } = await nativeHome(t);
  const { NativeInputs } = await import(
    '../../src/runtime/loaders/native-inputs.js'
  );
  const { FileArtifacts } = await import('../../src/runtime/storage/index.js');
  const { installCandidate, rollbackCandidate, installationTarget } =
    await import('../../src/plugins/application-harness/install.js');
  await mkdir(home);
  const name = 'claudecode';
  const inputs = new NativeInputs({
    home,
    scope: 'project',
    executable: process.execPath,
  });
  t.after(() => inputs.dispose());
  inputs.rememberTarget(name);
  const store = new FileArtifacts(join(root, 'store'));
  const path = 'skills/verify/SKILL.md';
  const content = '---\nname: verify\ndescription: Verify.\n---\nInspect.\n';
  const args = {
    store,
    name,
    appConfig: { root: 'resources' },
    targetSchema: undefined,
    request: {},
    options: { only: ['skills/verify'], confirm: true },
    locked: { installation: inputs.metadata! },
    runtime: { version: process.versions.node },
    baselineArtifact: await store.putJson({ kind: 'file-tree', files: [] }),
    candidateArtifact: await store.putJson({
      kind: 'file-tree',
      files: [
        { path, mode: 0o644, base64: Buffer.from(content).toString('base64') },
      ],
    }),
    authored: false,
  };
  // Never issue a confirmed write unless the preview has selected the temporary installation.
  const preview = await installCandidate({
    ...args,
    options: { ...args.options, confirm: false },
  });
  assert.equal(preview.home, home);
  assert.equal(preview.scope, 'project');
  const applied = await installCandidate(args);
  assert.ok(applied.receipt);
  assert.equal(await readFile(join(home, path), 'utf8'), content);
  await rollbackCandidate(name, {}, applied.receipt, true, args.locked);
  await assert.rejects(readFile(join(home, path)), /ENOENT/);
  await inputs.baseline(name, '1.0.0');
  await assert.rejects(
    installCandidate({
      ...args,
      locked: { installation: inputs.metadata! },
      runtime: { version: '1.0.0' },
      options: { ...args.options, confirm: false },
    }),
    /version mismatch/,
  );
  assert.throws(
    () =>
      installationTarget(
        name,
        {},
        { installation: { skipped: 'version mismatch' } },
      ),
    /--home/,
  );
});
