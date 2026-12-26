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
import { spawnSync } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(
  new URL(
    '../../examples/artifacts/kernel/mmoe-950dt/cannbot-catalog/catalog.mjs',
    import.meta.url,
  ),
);

test('the CANNBot catalog finds skills by path and opens only requested files', async (t) => {
  const parent = await mkdtemp(join(tmpdir(), 'mmoe-cannbot-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const root = join(parent, 'skills');
  const original = 'model/model-analysis/SKILL.md';
  const community = 'community/model-analysis/SKILL.md';
  const profiling = 'ops/profiling/SKILL.md';
  for (const path of [original, community, profiling]) {
    const file = join(root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, path + '\n');
  }
  await writeFile(
    join(root, 'rsi-skill-index.json'),
    JSON.stringify([
      { path: original, name: 'model-analysis', description: 'Model analysis' },
      {
        path: community,
        name: 'model-analysis',
        description: 'Community model analysis',
      },
      {
        path: profiling,
        name: 'profiling',
        description: 'Interpret NPU performance measurements',
      },
    ]),
  );
  const outside = join(parent, 'outside');
  await mkdir(outside);
  await writeFile(join(outside, 'file.txt'), 'outside');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  await symlink(outside, join(root, 'escape'), linkType);
  await symlink(join(root, 'ops'), join(root, 'inside'), linkType);

  const run = (...args) =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd: parent,
      env: { ...process.env, RSI_CANNBOT_SKILLS_ROOT: root },
      encoding: 'utf8',
    });
  const result = run('search', 'model-analysis');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    JSON.parse(result.stdout)
      .map(({ path }) => path)
      .sort(),
    [community, original],
  );
  assert.equal(run('read', community).stdout, community + '\n');
  const alias = 'inside/profiling/SKILL.md';
  assert.equal(run('read', alias).stdout, profiling + '\n');
  assert.equal(
    run('locate', alias).stdout.trim(),
    await realpath(join(root, profiling)),
  );
  for (const path of ['../outside/file.txt', 'escape/file.txt']) {
    const result = run('read', path);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /outside the catalog/);
  }
});
