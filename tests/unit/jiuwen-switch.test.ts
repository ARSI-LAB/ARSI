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
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  captureNativeHome,
  inspectNativeHome,
} from '../../src/plugins/application-harness/native/inventory.js';
import {
  applyNativeHome,
  rollbackNativeHome,
} from '../../src/plugins/application-harness/native/delivery.js';

const id = 'packages/audit';
const registration = { id: 'audit', source: 'builtin', installed: true };
const other = { id: 'other', source: 'local', installed: true };
const original =
  '{\r\n "plugins": [{"id":"audit", "source":"builtin", "installed": true, "enabled":false},\r\n' +
  JSON.stringify(other) +
  '], "private": "do-not-copy"\r\n}\r\n';

async function installation(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'jiuwen-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, '.jiuwenswarm');
  const target = { home, solver: 'jiuwenswarm' };
  const catalog = join(home, 'agent/workspace/plugins/plugin_packages');
  const pack = join(catalog, 'built_in/audit');
  const manifest = join(pack, 'manifest.json');
  const path = join(catalog, 'marketplace.json');
  await mkdir(pack, { recursive: true });
  await writeFile(manifest, '{"package_type":"plugin","id":"audit"}');
  await writeFile(path, original);
  async function prepare(action: 'disable' | 'enable') {
    const baseline = join(root, action + '-before');
    const candidate = join(root, action + '-after');
    await captureNativeHome(target, [id], baseline);
    await cp(baseline, candidate, { recursive: true });
    await writeFile(
      join(candidate, 'activation.json'),
      JSON.stringify({ [id]: action === 'enable' }),
    );
    return {
      target,
      baseline,
      candidate,
      only: [id],
      operations: { [id]: [action] },
      confirm: true,
    };
  }
  return { home, target, catalog, manifest, path, prepare };
}

test('JiuwenSwarm switches only the package gate and restores its bytes through both rollbacks', async (t) => {
  const { home, target, manifest, path, prepare } = await installation(t);
  assert.deepEqual((await inspectNativeHome(target)).nativeSwitches, [id]);
  const request = await prepare('disable');
  await assert.rejects(
    applyNativeHome({ ...request, operations: { [id]: ['enable'] } }),
    /Unauthorized/u,
  );
  const disable = await applyNativeHome(request);
  assert.ok(disable.receipt);
  assert.equal((await applyNativeHome(request)).changes.length, 0);
  const disabled = original.replace('installed": true', 'installed": false');
  assert.equal(await readFile(path, 'utf8'), disabled);
  assert.equal(JSON.parse(await readFile(manifest, 'utf8')).id, 'audit');
  assert.deepEqual((await inspectNativeHome(target)).disabledResources, [id]);
  const receipt = await readFile(
    join(home, '.arsi-history', disable.receipt + '.json'),
    'utf8',
  );
  assert.ok(!receipt.includes('do-not-copy'));
  const enable = await applyNativeHome(await prepare('enable'));
  assert.ok(enable.receipt);
  assert.equal(await readFile(path, 'utf8'), original);
  await rollbackNativeHome(target, enable.receipt, true);
  assert.equal(await readFile(path, 'utf8'), disabled);
  await rollbackNativeHome(target, disable.receipt, true);
  assert.equal(await readFile(path, 'utf8'), original);
});

test('JiuwenSwarm addresses reordered packages by ID and rejects an ownership change at rollback', async (t) => {
  const { target, path, prepare } = await installation(t);
  const disable = await applyNativeHome(await prepare('disable'));
  assert.ok(disable.receipt);
  const changed = { ...registration, installed: false };
  const write = (source: string) =>
    writeFile(
      path,
      JSON.stringify({ plugins: [other, { ...changed, source }] }),
    );
  await write('local');
  await assert.rejects(rollbackNativeHome(target, disable.receipt, true));
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')).plugins, [
    other,
    { ...changed, source: 'local' },
  ]);
  await write('builtin');
  await rollbackNativeHome(target, disable.receipt, true);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')).plugins, [
    other,
    registration,
  ]);
});

test('JiuwenSwarm refuses missing, ambiguous, shadowed or mismatched package registrations without parking files', async (t) => {
  const { target, path, catalog, manifest, prepare } = await installation(t);
  const request = await prepare('disable');
  for (const plugins of [
    [],
    [registration, registration],
    [{ ...registration, source: 'local' }],
    [{ id: 'audit', source: 'builtin', enabled: true }],
  ]) {
    const contents = JSON.stringify({ plugins });
    await writeFile(path, contents);
    await assert.rejects(applyNativeHome(request));
    assert.equal(await readFile(path, 'utf8'), contents);
    assert.equal(JSON.parse(await readFile(manifest, 'utf8')).id, 'audit');
  }
  await writeFile(path, original);
  await mkdir(join(catalog, 'local/audit'), { recursive: true });
  await assert.rejects(applyNativeHome(request), /Conflicting/u);
  await rm(join(catalog, 'local/audit'), { recursive: true });
  await writeFile(manifest, '{"package_type":"plugin","id":"another"}');
  await assert.rejects(inspectNativeHome(target), /identity mismatch/u);
  assert.equal(await readFile(path, 'utf8'), original);
});
