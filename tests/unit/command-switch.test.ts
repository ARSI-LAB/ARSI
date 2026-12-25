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
import test from 'node:test';
import {
  cp,
  realpath,
  mkdir,
  mkdtemp,
  rm,
  writeFile,
  readFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parsePluginList } from '../../src/plugins/application-harness/native/command-switch.js';
import {
  applyNativeHome,
  rollbackNativeHome,
} from '../../src/plugins/application-harness/native/delivery.js';
import {
  captureNativeHome,
  inspectNativeHome,
  locateNative,
} from '../../src/plugins/application-harness/native/inventory.js';

test(
  'a Hermes source launcher with no version never reports its date as the installed version',
  { skip: process.platform === 'win32' },
  async (t) => {
    const home = await realpath(
      await mkdtemp(join(tmpdir(), 'hermes-version-')),
    );
    t.after(() => rm(home, { recursive: true, force: true }));
    const executable = join(home, 'hermes');
    const script =
      '#!/usr/bin/env node\nconsole.log("Hermes Agent vunknown (2026.9.24)")\n';
    await writeFile(executable, script, { mode: 0o700 });
    const input = { home, solver: 'hermes', executable };
    const first = await locateNative(input);
    assert.match(first.version, /^unknown-[a-f0-9]{64}$/u);
    assert.equal((await locateNative(input)).version, first.version);
    await writeFile(executable, script + '\n');
    assert.notEqual((await locateNative(input)).version, first.version);
  },
);

test('only the selected user scope and unique local installations are eligible', () => {
  const target = {
    solver: 'qwencode',
    version: '0.28.0',
    scope: 'user' as const,
    home: join(tmpdir(), '.qwen'),
  };
  const listing =
    '✓ audit (1.0.0)\n Path: ' +
    join(target.home, 'extensions', 'audit') +
    '\n Enabled (User): false\n Enabled (Workspace): true\n';
  assert.equal(parsePluginList(target, listing).get('plugins/audit'), false);
  assert.equal(
    parsePluginList(target, listing.replace('.qwen', '.other')).size,
    0,
  );
  assert.throws(() => parsePluginList(target, listing + listing), /Ambiguous/);
  target.solver = 'minimaxcode';
  const row = {
    name: 'audit',
    pluginId: 'audit@local',
    marketplaceName: 'local',
    installed: true,
    enabled: false,
  };
  const parse = (...installed: unknown[]) =>
    parsePluginList(target, JSON.stringify({ installed }));
  assert.equal(parse(row).get('plugins/audit'), false);
  assert.equal(parse({ ...row, marketplaceName: 'external' }).size, 0);
  assert.throws(() => parse({ ...row, pluginId: 'other@local' }), /Ambiguous/);
  assert.throws(() => parse(row, row), /Ambiguous/);
});

test(
  'switching uses a verified executable, with separate preview, stale-content check and inverse receipt',
  { skip: process.platform === 'win32' },
  async (t) => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), 'cli-activation-')),
    );
    t.after(() => rm(root, { recursive: true, force: true }));
    const home = join(root, '.minimax');
    const key = 'plugins/audit',
      folder = join(home, key, '.claude-plugin');
    await mkdir(folder, { recursive: true });
    const manifest = join(folder, 'plugin.json');
    await writeFile(manifest, '{"name":"audit","version":"1.0.0"}');
    const state = join(home, 'state');
    await writeFile(state, 'enabled');
    const executable = join(root, 'mcode');
    await writeFile(
      executable,
      `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2).join(' ');
if(args==='--version'){console.log('0.7.8');process.exit(0);}
const p=process.env.MINIMAX_DATA_DIR+'/state';
if(args==='plugin list --json'){
 console.log(JSON.stringify({installed:[{name:'audit',marketplaceName:'local',pluginId:'audit@local',installed:true,enabled:fs.readFileSync(p,'utf8')==='enabled'}]}));
}else if(args==='plugin enable audit@local')fs.writeFileSync(p,'enabled');
else if(args==='plugin disable audit@local')fs.writeFileSync(p,'disabled');
else process.exit(1);
`,
      { mode: 0o700 },
    );
    const target = { solver: 'minimaxcode', home, executable };
    const baseline = join(root, 'before'),
      candidate = join(root, 'after');
    await captureNativeHome(target, [key], baseline);
    await cp(baseline, candidate, { recursive: true });
    await writeFile(
      join(candidate, 'activation.json'),
      JSON.stringify({ [key]: false }),
    );
    const input = {
      target,
      baseline,
      candidate,
      operations: { [key]: ['disable'] as const },
    };
    await assert.rejects(applyNativeHome(input), /--only/);
    const plan = { ...input, only: [key] };
    await assert.rejects(
      applyNativeHome({ ...plan, target: { solver: target.solver, home } }),
      /--executable/,
    );
    assert.equal(
      (await applyNativeHome(plan)).changes[0]?.operation,
      'disable',
    );
    assert.equal(await readFile(state, 'utf8'), 'enabled');
    const result = await applyNativeHome({ ...plan, confirm: true });
    assert.ok(result.receipt);
    assert.deepEqual((await inspectNativeHome(target)).disabledResources, [
      key,
    ]);
    assert.deepEqual((await applyNativeHome(plan)).changes, []);
    const extra = join(home, key, 'late.js');
    await writeFile(extra, 'changed');
    assert.ok(
      (await rollbackNativeHome(target, result.receipt, true)).conflicts.length,
    );
    assert.equal(await readFile(state, 'utf8'), 'disabled');
    await rm(extra);
    assert.ok((await rollbackNativeHome(target, result.receipt, true)).receipt);
    assert.equal(await readFile(state, 'utf8'), 'enabled');
  },
);
