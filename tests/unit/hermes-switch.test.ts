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
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  hermesStates,
  switchHermes,
} from '../../src/plugins/application-harness/native/hermes/plugins.js';

test('Hermes restricts native PM transactions to a verified user installation', async () => {
  const target = {
    solver: 'hermes',
    home: join(tmpdir(), '.hermes'),
    scope: 'user' as const,
    version: '1',
  };
  for (const change of [
    { scope: 'project' as const },
    { home: tmpdir() },
    { solver: 'custom' },
    { version: 'unverified' },
  ])
    await assert.rejects(
      hermesStates({ ...target, ...change }, process.execPath),
      /verified Hermes/,
    );
  await assert.rejects(hermesStates(target, 'hermes'), /verified Hermes/);
});

test(
  'Hermes CLI isolates local plugins, keeps grants intact and recovers after failures',
  { skip: process.platform === 'win32' },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'hermes-switch-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const home = join(root, '.hermes');
    const target = {
      solver: 'hermes',
      home,
      scope: 'user' as const,
      version: '1',
    };
    const executable = join(root, 'hermes');
    const plugin = async (name: string, manifest: string) => {
      const dir = join(home, 'plugins', name);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'plugin.yaml'), manifest);
      await writeFile(join(dir, '__init__.py'), 'def register(ctx): pass');
    };
    await plugin('local', 'name: local\ncapabilities: [tools.override]');
    await plugin('pending', 'name: pending\ncapabilities: [tools.override]');
    await plugin('provider', 'kind: exclusive');
    await plugin('other', 'name: alias');
    for (const name of ['removed', 'bundled', 'inactive'])
      await plugin(name, 'kind: standalone');
    const config =
      'plugins:\n  entries:\n    local:\n      granted_capabilities: [tools.override]\n';
    await writeFile(join(home, 'config.yaml'), config);
    const rows = [
      'local',
      'pending',
      'provider',
      'alias',
      'removed',
      'bundled',
      'inactive',
    ].map((name) => ({
      name,
      source: name === 'bundled' ? 'bundled' : 'user',
      removed: name === 'removed' ? 'recalled' : null,
      status: name === 'inactive' ? 'not enabled' : 'enabled',
    }));
    const listing = join(home, 'listing.json');
    await writeFile(listing, JSON.stringify(rows));
    await writeFile(
      executable,
      `#!/usr/bin/env node
const fs=require('node:fs'), assert=require('node:assert/strict');
const home=process.env.HERMES_HOME;
assert.equal(home,process.env.HOME+'/.hermes');
assert.equal(process.env.UV_OFFLINE,'1');
const [group,action,argument,...extra]=process.argv.slice(2);
assert.equal(group,'plugins');
assert.deepEqual(extra,[]);
const file=home+'/listing.json',rows=JSON.parse(fs.readFileSync(file));
if(action==='list'){
  assert.equal(argument,'--json');
  console.log(JSON.stringify(rows));
} else {
  assert.equal(argument,'local');
  assert.ok(['disable','enable'].includes(action));
  rows[0].status=action+'d';
  fs.writeFileSync(file,JSON.stringify(rows));
  if(action==='disable' && fs.existsSync(home+'/fail')) process.exit(1);
}
`,
      { mode: 0o700 },
    );
    const read = () => hermesStates(target, executable);
    const change = (on: boolean) =>
      switchHermes(target, executable, 'plugins/local', on);
    assert.deepEqual(
      [...(await read())],
      [
        ['plugins/local', true],
        ['plugins/inactive', false],
      ],
    );
    for (const id of [
      'plugins/pending',
      'plugins/../local',
      'plugins/--all',
      'plugins/bundled',
    ])
      await assert.rejects(
        switchHermes(target, executable, id, false),
        /Unsupported/,
      );
    await change(false);
    assert.equal((await read()).get('plugins/local'), false);
    await assert.rejects(change(false), /concurrently/);
    await change(true);
    await writeFile(join(home, 'fail'), '1');
    await assert.rejects(change(false), /native admission/);
    assert.equal((await read()).get('plugins/local'), true);
    assert.equal(await readFile(join(home, 'config.yaml'), 'utf8'), config);
    await writeFile(listing, JSON.stringify([...rows, rows[0]]));
    await assert.rejects(read(), /Ambiguous/);
    await writeFile(
      listing,
      JSON.stringify([{ ...rows[0], status: 'unknown' }]),
    );
    await assert.rejects(read(), /Unsupported/);
    const shadow = join(home, 'plugins', '.shadow');
    await mkdir(shadow);
    await writeFile(join(shadow, 'plugin.json'), '{"name":"local"}');
    await assert.rejects(read(), /Ambiguous/);
  },
);
