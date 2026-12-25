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
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { deliverSource } from '../../src/plugins/application-harness/source-delivery.js';

function file(path: string, bytes: string, mode = 0o644) {
  return { path, base64: Buffer.from(bytes).toString('base64'), mode };
}

test('source patch applies cleanly and refuses changed worktree content', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-delivery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const checkout = join(root, 'project');
  await mkdir(checkout);
  const git = (...args: string[]) =>
    promisify(execFile)('git', ['-c', 'core.autocrlf=false', ...args], {
      cwd: checkout,
    });
  await git('init', '--template=', '.');
  const original = [
    file('source/context.mjs', 'old\n'),
    file('source/remove.txt', 'delete\n'),
    file('source/tool', 'unchanged'),
    file('source/protected.txt', 'keep\n'),
    file('resources/skills/a/SKILL.md', 'private-to-resources'),
  ];
  for (const item of original.filter((item) =>
    item.path.startsWith('source/'),
  )) {
    await writeFile(
      join(checkout, item.path.slice(7)),
      Buffer.from(item.base64, 'base64'),
    );
  }
  await git('add', '.');
  const tree = () => git('write-tree').then(({ stdout }) => stdout.trim());
  const initialTree = await tree();
  const entry = { executable: 'node', args: ['context.mjs'] };
  const result = await deliverSource(
    root,
    'base',
    original,
    [
      file('source/context.mjs', 'new\n'),
      file('source/new dir/值.bin', '\0\u0001\u0002'),
      file('source/tool', 'unchanged', 0o755),
      file('source/protected.txt', 'keep\n'),
      file('resources/skills/a/SKILL.md', 'changed-resource'),
    ],
    true,
    { entry },
  );
  const patch = join(root, 'source.patch');
  const content = await readFile(patch);
  assert.deepEqual(result.patch, {
    path: 'source.patch',
    sha256: createHash('sha256').update(content).digest('hex'),
    paths: ['context.mjs', 'new dir/值.bin', 'remove.txt', 'tool'],
  });
  assert.deepEqual(result.entry, entry);
  assert.doesNotMatch(content.toString(), /protected.txt|resources|source\//);
  assert.match(content.toString(), /old mode 100644\nnew mode 100755/);
  const check = () => git('apply', '--check', '--index', patch);
  await writeFile(join(checkout, 'context.mjs'), 'local edit\n');
  await assert.rejects(check);
  assert.equal(await tree(), initialTree);
  assert.equal(
    await readFile(join(checkout, 'context.mjs'), 'utf8'),
    'local edit\n',
  );
  await git('checkout', '--', 'context.mjs');
  await check();
  await git('apply', '--index', patch);
  assert.equal(await readFile(join(checkout, 'context.mjs'), 'utf8'), 'new\n');
  assert.equal(
    await readFile(join(checkout, 'protected.txt'), 'utf8'),
    'keep\n',
  );
  assert.deepEqual(
    await readFile(join(checkout, 'new dir/值.bin')),
    Buffer.from([0, 1, 2]),
  );
  await assert.rejects(readFile(join(checkout, 'remove.txt')), {
    code: 'ENOENT',
  });
  assert.match((await git('ls-files', '--stage', 'tool')).stdout, /^100755 /);
  await git('apply', '--reverse', '--index', patch);
  assert.equal(await tree(), initialTree);
  await git('diff', '--exit-code');
  assert.equal((await git('ls-files', '--others')).stdout, '');
});

test('baseline export has an empty patch even if only resources changed', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-delivery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = [file('source/entry', 'same')];
  const result = await deliverSource(
    root,
    'base',
    input,
    [...input, file('resources/settings', 'new')],
    true,
    {},
  );
  assert.equal(result.baselineDigest, result.digest);
  assert.equal((await readFile(join(root, 'source.patch'))).length, 0);
  assert.match(
    await readFile(join(root, 'SOURCE.md'), 'utf8'),
    /Skip git apply/,
  );
});
