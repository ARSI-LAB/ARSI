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

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readHardwareContext as reader } from '../../src/plugins/proposer-operator/resources.js';

test('hardware context preserves the complete user text and hashes its original bytes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-hardware-context-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'hardware-context.md');
  const text =
    '\uFEFF# User hardware notes \u03bb\r\n\r\nCustom fields are allowed.  \r\n';
  await writeFile(path, text);
  const result = await reader(path);
  assert.equal(result.text, text);
  assert.equal(
    result.sha256,
    createHash('sha256')
      .update(await readFile(path))
      .digest('hex'),
  );
});

test('hardware context rejects missing, blank, unreadable and non-file inputs with field context', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-hardware-context-invalid-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(
    reader(join(root, 'missing.md')),
    /hardwareContextFile.*(read|exist|ENOENT)/i,
  );
  const blank = join(root, 'blank.md');
  await writeFile(blank, ' \r\n\t');
  await assert.rejects(reader(blank), /hardwareContextFile.*empty/i);
  const unreadable = join(root, 'unreadable.md');
  await writeFile(unreadable, 'private hardware');
  await chmod(unreadable, 0o000);
  // Containers with a DAC override can read this file despite its mode bits.
  const accessible = await readFile(unreadable).then(
    () => true,
    () => false,
  );
  if (accessible)
    assert.equal((await reader(unreadable)).text, 'private hardware');
  else await assert.rejects(reader(unreadable), /hardwareContextFile.*read/i);
  const directory = join(root, 'directory');
  await mkdir(directory);
  await assert.rejects(
    reader(directory),
    /hardwareContextFile.*(ordinary|file)/i,
  );
  const invalid = join(root, 'invalid.md');
  await writeFile(invalid, Buffer.from([0xff]));
  await assert.rejects(reader(invalid), /hardwareContextFile.*UTF-8/i);
  await t.test('rejects a link to an ordinary file', async (subtest) => {
    const source = join(root, 'source.md');
    const linked = join(root, 'linked.md');
    await writeFile(source, 'valid hardware context');
    try {
      await symlink(source, linked, 'file');
    } catch (error) {
      if (
        process.platform === 'win32' &&
        error instanceof Error &&
        'code' in error &&
        error.code === 'EPERM'
      ) {
        subtest.skip('Windows denied permission to create a file symlink');
        return;
      }
      throw error;
    }
    await assert.rejects(
      reader(linked),
      /hardwareContextFile.*(ordinary|symlink|file)/i,
    );
  });
});
