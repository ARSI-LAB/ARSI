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

import {
  nativeHome,
  temporaryRoot as fixture,
  directorySolvers,
} from '../helpers/native-home.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  chmod,
  mkdir,
  rm,
  readFile,
  writeFile,
  cp,
  stat,
} from 'node:fs/promises';
import { join } from 'node:path';
import {
  applyNativeHome,
  rollbackNativeHome,
} from '../../src/plugins/application-harness/native/delivery.js';
import {
  captureNativeHome,
  inspectNativeHome,
} from '../../src/plugins/application-harness/native/inventory.js';
import { installation } from '../../src/plugins/application-harness/native/registry.js';
import { verifyActivation } from '../../src/plugins/application-harness/activation.js';
import { resourceChanges } from '../../src/plugins/application-harness/provenance.js';
import { exportResources } from '../../src/plugins/application-harness/resources.js';
import { prepareHarnessRecipe } from '../../src/runtime/loaders/harness-recipe.js';

const id = 'skills/review';
const skill = '---\nname: review\ndescription: Review\n---\nReview all options';
const marker = 'activation.json';
const encode = (text: string) => Buffer.from(text).toString('base64');
const off = JSON.stringify({ [id]: false });
const on = JSON.stringify({ [id]: true });
for (const solver of directorySolvers) {
  test(
    solver +
      ' disables one skill, captures, reactivates and restores both directions',
    async (t) => {
      const { root: dir, home, baseline, candidate } = await nativeHome(t);
      const target = { solver, home };
      const folder = join(
        home,
        installation(solver).homeDirectories.skills!,
        'review',
      );
      const file = join(folder, 'SKILL.md');
      await mkdir(folder, { recursive: true });
      await writeFile(file, skill, { mode: 0o640 });
      if (process.platform !== 'win32') await chmod(file, 0o640);
      await captureNativeHome(target, [id], baseline);
      await cp(baseline, candidate, { recursive: true });
      await writeFile(join(candidate, marker), off);
      const apply = () =>
        applyNativeHome({
          target,
          baseline,
          candidate,
          operations: { [id]: ['disable'] },
          confirm: true,
        });
      await assert.rejects(
        applyNativeHome({
          target,
          baseline,
          candidate,
          operations: { [id]: ['delete'] },
          allowRemoval: [id],
        }),
        /Unauthorized/,
      );
      const plan = await apply();
      assert.deepEqual(plan.conflicts, []);
      assert.ok(plan.receipt);
      assert.ok(plan.changes.every((c) => c.operation === 'disable'));
      await assert.rejects(stat(file), { code: 'ENOENT' });
      assert.deepEqual((await apply()).changes, []);
      const empty = join(dir, 'empty');
      await mkdir(empty);
      for (const confirm of [false, true]) {
        const collision = await applyNativeHome({
          target,
          baseline: empty,
          candidate: baseline,
          confirm,
          only: [id],
          operations: { [id]: ['create'] },
        });
        assert.deepEqual(collision.conflicts, [
          id + ' (inactive resource exists)',
        ]);
        assert.ok(!collision.receipt);
        await assert.rejects(stat(file), { code: 'ENOENT' });
      }
      assert.deepEqual((await inspectNativeHome(target)).disabledResources, [
        id,
      ]);
      const inactive = join(dir, 'inactive');
      await captureNativeHome(target, [id], inactive);
      assert.equal(
        await readFile(join(inactive, id, 'SKILL.md'), 'utf8'),
        skill,
      );
      assert.deepEqual(
        JSON.parse(await readFile(join(inactive, marker), 'utf8')),
        { [id]: false },
      );
      await writeFile(join(candidate, marker), on);
      const restored = await applyNativeHome({
        target,
        baseline: inactive,
        candidate,
        operations: { [id]: ['enable'] },
        confirm: true,
      });
      assert.ok(restored.receipt);
      assert.equal(await readFile(file, 'utf8'), skill);
      if (process.platform !== 'win32')
        assert.equal((await stat(file)).mode & 0o777, 0o640);
      assert.ok(
        (await rollbackNativeHome(target, restored.receipt, true)).receipt,
      );
      await assert.rejects(stat(file), { code: 'ENOENT' });
      await writeFile(join(folder, 'late.sh'), 'concurrent change');
      assert.ok(
        (await rollbackNativeHome(target, plan.receipt, true)).conflicts.length,
      );
      await rm(join(folder, 'late.sh'));
      assert.ok((await rollbackNativeHome(target, plan.receipt, true)).receipt);
      assert.equal(await readFile(file, 'utf8'), skill);
    },
  );
}

test('operation checks reject duplicate, unrelated and inverse switch edits', () => {
  const verify = (text: string) =>
    verifyActivation(
      [{ path: marker, change: 'create', before: null, after: encode(text) }],
      { [id]: ['disable'] },
      false,
    );
  verify(off);
  assert.deepEqual(
    resourceChanges(
      [],
      [{ path: marker, base64: encode(on), mode: 420 }],
      false,
      true,
    ),
    [],
  );
  for (const invalid of [
    on,
    '{"skills/review":false,"skills/other":true}',
    '{"skills/review":true,"skills/review":false}',
    '{"skills/review":"false"}',
  ])
    assert.throws(() => verify(invalid));
  assert.deepEqual(
    resourceChanges(
      [],
      [{ path: marker, base64: encode(off), mode: 420 }],
      false,
      true,
    ),
    [{ path: id, operation: 'disable', origin: 'user-provided' }],
  );
});

test('a disabled resource never appears in a standalone export or grants content access', async (t) => {
  const root = await fixture(t);
  const home = join(root, 'home'),
    candidate = join(root, 'candidate');
  await mkdir(join(home, id), { recursive: true });
  await writeFile(join(home, id, 'SKILL.md'), skill);
  await cp(home, candidate, { recursive: true });
  await writeFile(join(candidate, marker), off);
  await writeFile(join(candidate, id, 'SKILL.md'), skill + ' changed');
  await assert.rejects(
    applyNativeHome({
      target: { solver: 'claudecode', home },
      baseline: home,
      candidate,
      operations: { [id]: ['disable'] },
      confirm: true,
    }),
    /Unauthorized/,
  );
  await writeFile(
    join(root, 'e.yaml'),
    'evaluation: {solver: {name: claudecode, config: {resources: {path: home}}}}\nbenchmark: gpqa\n',
  );
  const recipe = await prepareHarnessRecipe(
    {
      algorithm: 'greedy',
      evaluation: 'e.yaml',
      optimization: {
        editable: { skills: [{ name: 'review', operations: ['disable'] }] },
      },
    },
    join(root, 'rsi.yaml'),
  );
  assert.ok(JSON.stringify(recipe.application).includes(marker));
  assert.equal(await exportResources(candidate, 'claudecode'), null);
  await assert.rejects(stat(join(candidate, marker)), { code: 'ENOENT' });
  await assert.rejects(stat(join(candidate, id, 'SKILL.md')), {
    code: 'ENOENT',
  });
});

test('parking an HTTP registration leaves unrelated keys untouched and can be undone', async (t) => {
  const dir = await fixture(t),
    home = join(dir, 'home');
  await mkdir(home);
  const target = { home, solver: 'claudecode' },
    key = 'mcpServers/probe';
  const file = join(home, '.mcp.json');
  const text =
    '{"mcpServers":{"probe":{"type":"http","url":"https://example.org/mcp"},"other":{"command":"keep"}}}';
  await writeFile(file, text);
  const baseline = join(dir, 'before'),
    candidate = join(dir, 'after');
  await captureNativeHome(target, [key], baseline);
  await cp(baseline, candidate, { recursive: true });
  await writeFile(join(candidate, marker), JSON.stringify({ [key]: false }));
  const result = await applyNativeHome({
    target,
    baseline,
    candidate,
    operations: { [key]: ['disable'] },
    confirm: true,
  });
  assert.ok(result.receipt);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).mcpServers, {
    other: { command: 'keep' },
  });
  await captureNativeHome(target, [key], join(dir, 'disabled'));
  assert.ok((await rollbackNativeHome(target, result.receipt, true)).receipt);
  assert.equal(await readFile(file, 'utf8'), text);
});

test('a parked DeepAgents subagent with empty directories is not an installed duplicate', async (t) => {
  const root = await fixture(t),
    home = join(root, 'home'),
    key = 'subagents/reviewer';
  const dir = join(home, key, 'lib');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'task.py'), 'def review(): return 1');
  const target = { solver: 'deepagents', home };
  const baseline = join(root, 'before'),
    candidate = join(root, 'after');
  await captureNativeHome(target, [key], baseline);
  await cp(baseline, candidate, { recursive: true });
  await writeFile(join(candidate, marker), JSON.stringify({ [key]: false }));
  const result = await applyNativeHome({
    target,
    baseline,
    candidate,
    operations: { [key]: ['disable'] },
    confirm: true,
  });
  assert.ok(result.receipt);
  assert.deepEqual((await inspectNativeHome(target)).disabledResources, [key]);
  await captureNativeHome(target, [key], join(root, 'again'));
  assert.ok((await rollbackNativeHome(target, result.receipt, true)).receipt);
  assert.equal(
    await readFile(join(dir, 'task.py'), 'utf8'),
    'def review(): return 1',
  );
});

test('native server activation protects the actual endpoint through rollback', async (t) => {
  const root = await fixture(t),
    home = join(root, 'home'),
    key = 'mcpServers/probe';
  await mkdir(home);
  const target = { solver: 'opencode', home };
  const file = join(home, 'opencode.json');
  const initial =
    '{"mcp":{"probe":{"type":"remote","url":"https://example.org/mcp","oauth":false}}}';
  await writeFile(file, initial);
  const baseline = join(root, 'before'),
    candidate = join(root, 'after');
  await captureNativeHome(target, [key], baseline);
  await cp(baseline, candidate, { recursive: true });
  await writeFile(join(candidate, marker), JSON.stringify({ [key]: false }));
  const apply = () =>
    applyNativeHome({
      target,
      baseline,
      candidate,
      operations: { [key]: ['disable'] },
      confirm: true,
    });
  await writeFile(file, initial.replace('example.org', 'changed.org'));
  assert.ok((await apply()).conflicts.length);
  await writeFile(file, initial);
  const plan = await apply();
  assert.ok(plan.receipt);
  const changed = await readFile(file, 'utf8');
  assert.equal(JSON.parse(changed).mcp.probe.enabled, false);
  assert.deepEqual((await inspectNativeHome(target)).disabledResources, [key]);
  await captureNativeHome(target, [key], join(root, 'disabled'));
  await writeFile(file, changed.replace('example.org', 'changed.org'));
  assert.ok(
    (await rollbackNativeHome(target, plan.receipt, true)).conflicts.length,
  );
  await writeFile(file, changed);
  assert.ok((await rollbackNativeHome(target, plan.receipt, true)).receipt);
  assert.equal(await readFile(file, 'utf8'), initial);
});

test('registry-only changes conflict when another process swaps installed plugin files', async (t) => {
  const root = await fixture(t),
    home = join(root, 'home'),
    key = 'plugins/check';
  const target = { solver: 'claudecode', home };
  const cache = join(home, 'plugins/cache/local/check/1.0.0');
  await mkdir(join(cache, '.claude-plugin'), { recursive: true });
  await writeFile(
    join(home, 'plugins/installed_plugins.json'),
    JSON.stringify({
      version: 2,
      plugins: {
        'check@local': [
          { version: '1.0.0', scope: 'user', installPath: cache },
        ],
      },
    }),
  );
  await writeFile(
    join(cache, '.claude-plugin/plugin.json'),
    '{"name":"check","version":"1.0.0"}',
  );
  const settings = join(home, 'settings.json');
  const initial =
    '{"enabledPlugins":{"check@local":true},"language":"English"}';
  await writeFile(settings, initial);
  const baseline = join(root, 'before'),
    candidate = join(root, 'after');
  await captureNativeHome(target, [key], baseline);
  await cp(baseline, candidate, { recursive: true });
  await writeFile(join(candidate, marker), JSON.stringify({ [key]: false }));
  const plan = await applyNativeHome({
    target,
    baseline,
    candidate,
    operations: { [key]: ['disable'] },
    confirm: true,
  });
  assert.ok(plan.receipt);
  assert.equal(
    JSON.parse(await readFile(settings, 'utf8')).enabledPlugins['check@local'],
    false,
  );
  const surprise = join(cache, 'unexpected.js');
  await writeFile(surprise, 'malformed');
  assert.ok(
    (await rollbackNativeHome(target, plan.receipt, true)).conflicts.length,
  );
  await rm(surprise);
  assert.ok((await rollbackNativeHome(target, plan.receipt, true)).receipt);
  assert.equal(await readFile(settings, 'utf8'), initial);
});

test('all directory adapters keep creation, replacement, removal and restoration independent', async (t) => {
  for (const solver of directorySolvers) {
    const dir = await fixture(t);
    const home = join(dir, 'home'),
      empty = join(dir, 'empty'),
      original = join(dir, 'original'),
      edited = join(dir, 'edited');
    const target = { home, solver };
    const file = join(
      home,
      installation(solver).homeDirectories.skills!,
      'review',
      'SKILL.md',
    );
    await mkdir(home);
    await mkdir(empty);
    if (solver === 'deepagents') {
      const { defaultResourceFiles, saveFile } = await import(
        '../../src/plugins/application-harness/native/format.js'
      );
      for (const file of await defaultResourceFiles(solver))
        await saveFile(empty, file);
    }
    await cp(empty, original, { recursive: true });
    await mkdir(join(original, id), { recursive: true });
    await writeFile(join(original, id, 'SKILL.md'), skill);
    await cp(original, edited, { recursive: true });
    await writeFile(join(edited, id, 'SKILL.md'), skill + ' twice');
    const apply = (
      baseline: string,
      candidate: string,
      action: 'create' | 'modify' | 'delete',
      removal = false,
    ) =>
      applyNativeHome({
        target,
        baseline,
        candidate,
        only: [id],
        operations: { [id]: [action] },
        confirm: true,
        ...(removal ? { allowRemoval: [id] } : {}),
      });
    const create = await apply(empty, original, 'create');
    assert.ok(create.receipt, solver);
    assert.equal(await readFile(file, 'utf8'), skill);
    await assert.rejects(apply(original, edited, 'create'), /Unauthorized/);
    const edit = await apply(original, edited, 'modify');
    assert.ok(edit.receipt);
    assert.equal(await readFile(file, 'utf8'), skill + ' twice');
    await assert.rejects(apply(edited, empty, 'delete'), /separate permission/);
    const remove = await apply(edited, empty, 'delete', true);
    assert.ok(remove.receipt);
    await assert.rejects(stat(file), { code: 'ENOENT' });
    assert.ok((await rollbackNativeHome(target, remove.receipt, true)).receipt);
    assert.equal(await readFile(file, 'utf8'), skill + ' twice');
    assert.ok((await rollbackNativeHome(target, edit.receipt, true)).receipt);
    assert.equal(await readFile(file, 'utf8'), skill);
    assert.ok((await rollbackNativeHome(target, create.receipt, true)).receipt);
    await assert.rejects(stat(file), { code: 'ENOENT' });
  }
});

test('a switch requires the complete old installation or an already completed move', async (t) => {
  const root = await fixture(t),
    home = join(root, 'home'),
    baseline = join(root, 'live'),
    candidate = join(root, 'paused');
  const target = { solver: 'claudecode', home };
  await mkdir(home);
  await mkdir(join(baseline, id), { recursive: true });
  await writeFile(join(baseline, id, 'SKILL.md'), skill);
  await cp(baseline, candidate, { recursive: true });
  await writeFile(join(candidate, marker), off);
  const pause = () =>
    applyNativeHome({
      target,
      baseline,
      candidate,
      operations: { [id]: ['disable'] },
      confirm: true,
    });
  const enable = () =>
    applyNativeHome({
      target,
      baseline: candidate,
      candidate: baseline,
      operations: { [id]: ['enable'] },
      confirm: true,
    });
  for (const attempt of [pause, enable]) {
    const plan = await attempt();
    assert.ok(plan.conflicts.length);
    assert.equal(plan.receipt, undefined);
    assert.deepEqual((await inspectNativeHome(target)).resources, []);
  }
  const file = join(home, id, 'SKILL.md');
  await mkdir(join(home, id), { recursive: true });
  await writeFile(file, skill);
  const applied = await pause();
  assert.ok(applied.receipt);
  await writeFile(file, skill);
  for (const attempt of [
    pause,
    enable,
    () => rollbackNativeHome(target, applied.receipt!, true),
  ]) {
    const plan = await attempt();
    assert.ok(plan.conflicts.length);
    assert.equal(plan.receipt, undefined);
  }
  await rm(file);
  assert.ok((await enable()).receipt);
  assert.deepEqual((await enable()).changes, []);
});

test('do not switch a registered plugin based on an unrelated local namesake', async (t) => {
  const root = await fixture(t),
    home = join(root, 'home');
  const key = 'plugins/audit';
  await mkdir(join(home, key), { recursive: true });
  await writeFile(
    join(home, key, 'kimi.plugin.json'),
    '{"name":"audit","version":"1.0.0"}',
  );
  await writeFile(
    join(home, 'plugins/installed.json'),
    JSON.stringify({
      version: 1,
      plugins: [{ id: 'audit', root: join(root, 'external'), enabled: false }],
    }),
  );
  await assert.rejects(
    captureNativeHome(
      { solver: 'kimicode', home },
      [key],
      join(root, 'capture'),
    ),
    /registered plugin/,
  );
  await rm(join(home, 'plugins/installed.json'));
  await mkdir(join(home, key, '.claude-plugin'));
  await writeFile(
    join(home, key, '.claude-plugin/plugin.json'),
    '{"name":"audit","version":"1.0.0"}',
  );
  await writeFile(
    join(home, 'settings.json'),
    '{"enabledPlugins":{"audit@local":true}}',
  );
  await writeFile(
    join(home, 'plugins/installed_plugins.json'),
    JSON.stringify({
      version: 2,
      plugins: { 'audit@local': [{ version: '1.0.0', scope: 'project' }] },
    }),
  );
  for (const solver of ['claudecode', 'codebuddy'])
    await assert.rejects(
      inspectNativeHome({ solver, home }),
      /registered plugin/,
    );
});
