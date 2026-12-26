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
import { afterEach, beforeEach, test } from 'node:test';
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import {
  registry,
  registryDirectory,
  registryEditor,
} from '../../src/plugins/application-harness/native/registrations.js';
import {
  compare,
  finish,
  type Change,
} from '../../src/plugins/application-harness/native/transaction.js';
import {
  captureNativeHome,
  inspectNativeHome,
  type DirectoryHome,
} from '../../src/plugins/application-harness/native/inventory.js';
import {
  applyNativeHome,
  rollbackNativeHome,
} from '../../src/plugins/application-harness/native/delivery.js';

let home: string;
beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), 'native-registry-')));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});
function target(solver: string): DirectoryHome {
  return { home, solver, version: 'unverified', scope: 'user' };
}
async function put(path: string, data: string) {
  await mkdir(dirname(join(home, path)), { recursive: true });
  await writeFile(join(home, path), data);
}

test('a DSH profile switches only the linked local package and restores the previous bundle order', async (t) => {
  const native = target('dsh');
  const work = await realpath(await mkdtemp(join(tmpdir(), 'dsh-bundle-')));
  t.after(() => rm(work, { recursive: true, force: true }));
  const id = 'plugins/inspection',
    name = 'dispatch-audit';
  const dir = join(home, id);
  const profile = join(home, 'package.json');
  const list = ['@deepseek-ai/dsh-base', name, '@deepseek-ai/dsh-headless'];
  const original =
    JSON.stringify(
      {
        private: true,
        dependencies: { [name]: 'link:' + dir },
        dsh: { profile: { bundles: list } },
      },
      null,
      2,
    ) + '\n';
  await put('package.json', original);
  await put(
    id + '/package.json',
    JSON.stringify({
      name,
      version: '1.0.0',
      type: 'module',
      main: './index.js',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }),
  );
  await put(id + '/index.js', 'export default {};\n');
  await put(
    id + '/cordis.patch.yml',
    '- id: system-prompt\n  config:\n    personaSuffix: audit\n',
  );
  const link = join(home, 'node_modules', name);
  await mkdir(dirname(link));
  await symlink(dir, link, 'junction');
  async function prepare(action: 'disable' | 'enable') {
    const baseline = join(work, action + '-baseline'),
      candidate = join(work, action + '-candidate');
    await captureNativeHome(native, [id], baseline);
    await cp(baseline, candidate, { recursive: true });
    await writeFile(
      join(candidate, 'activation.json'),
      JSON.stringify({ [id]: action === 'enable' }),
    );
    return {
      target: native,
      baseline,
      candidate,
      only: [id],
      operations: { [id]: [action] },
      confirm: true,
    };
  }
  const disable = await prepare('disable');
  assert.deepEqual((await inspectNativeHome(native)).nativeSwitches, [id]);
  const disabled = await applyNativeHome(disable);
  assert.ok(disabled.receipt);
  const after = await readFile(profile, 'utf8');
  assert.deepEqual(
    JSON.parse(after).dsh.profile.bundles,
    list.filter((x) => x !== name),
  );
  assert.equal(await realpath(link), dir);
  assert.deepEqual((await inspectNativeHome(native)).disabledResources, [id]);
  assert.deepEqual((await applyNativeHome(disable)).changes, []);
  const enabled = await applyNativeHome(await prepare('enable'));
  assert.ok(enabled.receipt);
  assert.deepEqual((await inspectNativeHome(native)).disabledResources, []);
  assert.ok((await rollbackNativeHome(native, enabled.receipt, true)).receipt);
  assert.equal(await readFile(profile, 'utf8'), after);
  await writeFile(profile, after.replace('dsh-base', 'dsh-other'));
  await assert.rejects(
    rollbackNativeHome(native, disabled.receipt, true),
    /order or dependencies/,
  );
  await writeFile(profile, after);
  assert.ok((await rollbackNativeHome(native, disabled.receipt, true)).receipt);
  assert.equal(await readFile(profile, 'utf8'), original);
  const empty = join(work, 'empty');
  await mkdir(empty);
  await assert.rejects(
    applyNativeHome({
      ...disable,
      candidate: empty,
      operations: { [id]: ['delete'] },
      allowRemoval: [id],
    }),
    /native installer/,
  );
  assert.equal(await realpath(link), dir);
  await rm(link);
  await assert.rejects(applyNativeHome(disable), /supported installed plugin/);
  assert.equal(await readFile(profile, 'utf8'), original);
});

test('Claude Code keeps the required map when the last MCP server is disabled or removed', async (t) => {
  const native = target('claudecode');
  const work = await mkdtemp(join(tmpdir(), 'native-mcp-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const id = 'mcpServers/proof';
  const path = join(home, '.mcp.json');
  const original =
    '{\r\n  "mcpServers": { "proof" : {"type":"http","url":"https://example.org/mcp"} }\r\n}\r\n';
  await put('.mcp.json', original);
  const baseline = join(work, 'baseline'),
    candidate = join(work, 'candidate');
  await captureNativeHome(native, [id], baseline);
  await cp(baseline, candidate, { recursive: true });
  await writeFile(
    join(candidate, 'activation.json'),
    JSON.stringify({ [id]: false }),
  );
  for (const action of ['disable', 'delete'] as const) {
    if (action === 'delete') {
      await rm(join(candidate, 'activation.json'));
      await rm(join(candidate, 'mcp/proof.json'));
    }
    const result = await applyNativeHome({
      target: native,
      baseline,
      candidate,
      only: [id],
      confirm: true,
      operations: { [id]: [action] },
      ...(action === 'delete' ? { allowRemoval: [id] } : {}),
    });
    assert.ok(result.receipt);
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), {
      mcpServers: {},
    });
    assert.ok((await rollbackNativeHome(native, result.receipt, true)).receipt);
    assert.equal(await readFile(path, 'utf8'), original);
  }
});

test('OpenCode preserves distinct top-level auto-loaded JS and TS modules through activation, edits and removal', async (t) => {
  const native = target('opencode');
  const work = await mkdtemp(join(tmpdir(), 'native-opencode-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const id = 'plugins/probe.js',
    other = 'plugins/probe.ts';
  const original = 'export const Probe = async () => ({});';
  for (const path of [id, other, 'plugins/ignored.mjs'])
    await put(path, original);
  const baseline = join(work, 'before'),
    candidate = join(work, 'after');
  const { resources } = await inspectNativeHome(native);
  assert.deepEqual(resources, [id, other]);
  await captureNativeHome(native, [id, other], baseline);
  for (const suffix of ['js', 'ts'])
    assert.equal(
      await readFile(
        join(baseline, 'plugins/probe.' + suffix, 'index.' + suffix),
        'utf8',
      ),
      original,
    );
  await cp(baseline, candidate, { recursive: true });
  const base = {
    target: native,
    baseline,
    candidate,
    only: [id],
    confirm: true,
  };
  const marker = join(candidate, 'activation.json');
  await writeFile(marker, JSON.stringify({ [id]: false }));
  const disable = () =>
    applyNativeHome({ ...base, operations: { [id]: ['disable'] } });
  await put(
    'opencode.json',
    JSON.stringify({ plugin: [pathToFileURL(join(home, id)).href] }),
  );
  await assert.rejects(disable(), /explicitly imported/u);
  await put(
    'opencode.json',
    JSON.stringify({ plugin: ['./plugins/probe.ts'] }),
  );
  const off = await disable();
  assert.ok(off.receipt);
  await assert.rejects(readFile(join(home, id)), { code: 'ENOENT' });
  assert.equal(await readFile(join(home, other), 'utf8'), original);
  const archived = join(work, 'archived');
  await captureNativeHome(native, [id, other], archived);
  const on = await applyNativeHome({
    ...base,
    baseline: archived,
    candidate: baseline,
    operations: { [id]: ['enable'] },
  });
  assert.ok(on.receipt);
  assert.equal(await readFile(join(home, id), 'utf8'), original);
  assert.ok((await rollbackNativeHome(native, on.receipt, true)).receipt);
  assert.ok((await rollbackNativeHome(native, off.receipt, true)).receipt);
  await rm(marker);
  const moduleFile = join(candidate, id, 'index.js');
  await writeFile(moduleFile, original + '\n// edited');
  const edit = await applyNativeHome({
    ...base,
    operations: { [id]: ['modify'] },
  });
  assert.ok(edit.receipt);
  assert.equal(
    await readFile(join(home, id), 'utf8'),
    original + '\n// edited',
  );
  assert.ok((await rollbackNativeHome(native, edit.receipt, true)).receipt);
  await rm(join(candidate, id), { recursive: true });
  const remove = await applyNativeHome({
    ...base,
    operations: { [id]: ['delete'] },
    allowRemoval: [id],
  });
  assert.ok(remove.receipt);
  const create = await applyNativeHome({
    ...base,
    baseline: candidate,
    candidate: baseline,
    operations: { [id]: ['create'] },
  });
  assert.ok(create.receipt);
  assert.equal(await readFile(join(home, id), 'utf8'), original);
});

async function disable(t: DirectoryHome) {
  const changes: Change[] = [];
  for (const { id, path, field, value } of (await registry(t)).values()) {
    if (value)
      changes.push({
        id,
        path,
        field,
        before: 'true',
        after: 'false',
        switch: 'disable',
        registry: true,
      });
  }
  assert.ok(changes.length);
  const editor = await registryEditor(t, changes);
  const preview = await compare(t, changes, editor);
  assert.deepEqual(preview.conflicts, []);
  const result = await finish(t, preview, [], true);
  assert.ok(result.receipt);
  const receipt = await readFile(
    join(home, '.arsi-history', result.receipt + '.json'),
    'utf8',
  );
  assert.ok(!receipt.includes('do-not-copy'));
  assert.deepEqual(
    [...(await registry(t))].map(([, r]) => r.value),
    changes.map(() => false),
  );
  return JSON.parse(receipt).undo as Change[];
}
async function undo(t: DirectoryHome, changes: Change[]) {
  const editor = await registryEditor(t, changes);
  const plan = await compare(t, changes, editor);
  assert.deepEqual(plan.conflicts, []);
  assert.ok((await finish(t, plan, [], true)).receipt);
}
for (const name of ['claudecode', 'codebuddy']) {
  test(
    name + ' keeps the marketplace key and updates only its boolean',
    async () => {
      const t = target(name);
      const text =
        '{\r\n  "enabledPlugins" : {"audit@local-factory": true},\r\n  "private": "do-not-copy"\r\n}';
      await put('settings.json', text);
      const path = 'plugins/cache/local-factory/audit/1.0.0';
      await mkdir(join(home, path), { recursive: true });
      const item = {
        scope: 'user',
        version: '1.0.0',
        installPath: join(home, path),
      };
      const index = 'plugins/installed_plugins.json';
      await put(
        index,
        JSON.stringify({
          version: 2,
          plugins: { 'audit@local-factory': [item] },
        }),
      );
      assert.equal(await registryDirectory(t, 'plugins/audit'), path);
      const rollback = await disable(t);
      assert.equal(
        await readFile(join(home, 'settings.json'), 'utf8'),
        text.replace('true', 'false'),
      );
      await undo(t, rollback);
      assert.equal(await readFile(join(home, 'settings.json'), 'utf8'), text);
      await put(
        index,
        JSON.stringify({
          version: 2,
          plugins: {
            'audit@local-factory': [{ ...item, installPath: dirname(home) }],
          },
        }),
      );
      await assert.rejects(registryDirectory(t, 'plugins/audit'), /Untrusted/u);
      await put(
        'settings.json',
        '{"enabledPlugins":{"audit@one":true,"audit@two":false}}',
      );
      await assert.rejects(registry(t), /Ambiguous/u);
    },
  );
}

test('TRAE uses its active plugin version and restores implicitly enabled MCP exactly', async () => {
  const t = target('trae');
  const path = 'traecli.toml';
  const text = [
    '[plugins."audit@local"]',
    '  enabled = true  # do-not-copy',
    '',
    '[mcp_servers.test-mcp]',
    'command = "echo"',
    'args = ["yes"]',
    '',
    '[mcp_servers.other]',
    'enabled = true',
    'url = "https://example.test"',
    '',
  ].join('\r\n');
  await put(path, text);
  await put('plugins/cache/local/audit/.active-version', '1.0.0\n');
  await mkdir(join(home, 'plugins/cache/local/audit/1.0.0'));
  assert.equal(
    await registryDirectory(t, 'plugins/audit'),
    'plugins/cache/local/audit/1.0.0',
  );
  const rollback = await disable(t);
  assert.equal(rollback.length, 3);
  const updated = await readFile(join(home, path), 'utf8');
  assert.equal(
    updated,
    text
      .replaceAll('enabled = true', 'enabled = false')
      .replace('command =', 'enabled = false\r\ncommand ='),
  );
  await undo(t, rollback);
  assert.equal(await readFile(join(home, path), 'utf8'), text);
  await put('plugins/cache/local/audit/.active-version', '../other');
  await assert.rejects(registryDirectory(t, 'plugins/audit'), /version/u);
});
for (const solver of ['opencode', 'kimicode', 'pi', 'simpleagent']) {
  test(
    solver +
      ' toggles MCP without storing private options or overwriting other edits',
    async () => {
      const t = target(solver);
      const [path, group] =
        solver === 'opencode'
          ? ['opencode.json', 'mcp']
          : ['mcp.json', 'mcpServers'];
      const text =
        '{"' +
        group +
        '": {"local":{"command":"echo"}, "tools": {"enabled" : true, "headers":{"authorization":"do-not-copy"}}}, "theme":"dark"}';
      await put(path, text);
      const rollback = await disable(t);
      assert.equal(rollback.length, 2);
      const updated = await readFile(join(home, path), 'utf8');
      assert.equal(
        updated,
        text
          .replace('"echo"', '"echo","enabled":false')
          .replace('true', 'false'),
      );
      await put(path, updated.replace('dark', 'light'));
      await undo(t, rollback);
      assert.equal(
        await readFile(join(home, path), 'utf8'),
        text.replace('dark', 'light'),
      );
    },
  );
}
test('Kimi re-resolves the registered name after an array reorder', async () => {
  const t = target('kimicode');
  const path = 'plugins/installed.json';
  await put(path, '{"version":1,"plugins":[{"id":"audit","enabled":true}]}');
  const rollback = await disable(t);
  const reordered =
    '{"version":1,"plugins":[{"id":"other","enabled":false},{"id":"audit","enabled":false}]}';
  await put(path, reordered);
  await undo(t, rollback);
  assert.equal(
    await readFile(join(home, path), 'utf8'),
    reordered.replace('"audit","enabled":false', '"audit","enabled":true'),
  );
});
test('Kimi captures only the managed copy, never the original local source', async () => {
  const t = target('kimicode');
  const path = 'plugins/installed.json',
    dir = 'plugins/managed/audit';
  const item = {
    id: 'audit',
    root: join(home, dir),
    originalSource: dirname(home),
    enabled: true,
  };
  await mkdir(item.root, { recursive: true });
  await put(path, JSON.stringify({ version: 1, plugins: [item] }));
  assert.equal(await registryDirectory(t, 'plugins/audit'), dir);
  await put(
    path,
    JSON.stringify({
      version: 1,
      plugins: [{ ...item, root: item.originalSource }],
    }),
  );
  assert.equal(await registryDirectory(t, 'plugins/audit'), undefined);
});
test('ZCode changes the nested registration and keeps the outer settings untouched', async () => {
  const t = target('zcode'),
    path = 'cli/config.json';
  const text =
    '{"plugins":{"enabledPlugins":{"audit@local":true}},"enabledPlugins":{"audit":false}}';
  await put(path, text);
  const rollback = await disable(t);
  assert.equal(
    await readFile(join(home, path), 'utf8'),
    text.replace('true', 'false'),
  );
  await undo(t, rollback);
  assert.equal(await readFile(join(home, path), 'utf8'), text);
});
test('Reject duplicate keys, unknown changes and forged restoration metadata', async () => {
  const t = target('claudecode');
  await put(
    'settings.json',
    '{"enabledPlugins":{"audit@local":true,"audit@local":false}}',
  );
  await assert.rejects(registry(t));
  await put(
    'settings.json',
    '{"enabledPlugins":{"audit@local":true},"private":true}',
  );
  const [change] = await disable(t);
  for (const bad of [
    { path: 'other.json' },
    { field: ['private'] },
    { after: '1' },
    { switch: 'disable' as const },
    { restore: 'do-not-copy' },
  ]) {
    await assert.rejects(
      registryEditor(t, [{ ...change, ...bad }]),
      /Invalid/u,
    );
  }
  await assert.rejects(registryEditor(t, [change, change]), /Invalid/u);
  const editor = await registryEditor(t, [change]);
  const different = Buffer.from('{"enabledPlugins":{"audit@elsewhere":false}}');
  assert.equal(editor.conflict(different, change.field!), true);
});
