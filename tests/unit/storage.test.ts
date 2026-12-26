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
import {
  mkdtemp,
  rm,
  mkdir,
  writeFile,
  readFile,
  readdir,
  symlink,
  access,
  rename,
} from 'node:fs/promises';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ArtifactEntryError,
  FileArtifacts,
  FileFacts,
  FileWorkspaces,
} from '../../src/runtime/storage/index.js';
test('immutable artifacts round-trip and reject symlinks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-store-'));
  try {
    const store = new FileArtifacts(join(root, 'store'));
    await mkdir(join(root, 'input'));
    await writeFile(join(root, 'input/input.txt'), 'one');
    const ref = await store.capture(join(root, 'input'));
    await store.materialize(ref, join(root, 'copy'));
    assert.equal(await readFile(join(root, 'copy/input.txt'), 'utf8'), 'one');
    await mkdir(join(root, 'outside'));
    await symlink(
      join(root, 'outside'),
      join(root, 'input/escape'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    await assert.rejects(
      store.capture(join(root, 'input')),
      /symbolic|symlink/i,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test(
  'capture rejects distinct Linux filenames decoded to the same path',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'rsi-capture-'));
    const input = join(root, 'input');
    const invalidName = Buffer.concat([
      Buffer.from(input + '/'),
      Buffer.from([0xff]),
    ]);
    t.after(async () => {
      await rm(invalidName, { force: true });
      await rm(root, { recursive: true, force: true });
    });
    await mkdir(input);
    await writeFile(invalidName, 'one');
    await writeFile(join(input, '\uFFFD'), 'two');
    const store = new FileArtifacts(join(root, 'store'));
    await assert.rejects(
      store.capture(input),
      (error) =>
        error instanceof ArtifactEntryError &&
        /Duplicate artifact file path/.test(error.message),
    );
  },
);
test('facts write only their records and reject unsafe identifiers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-facts-'));
  try {
    const store = new FileFacts(root);
    await store.write('calls', 'one', {
      experimentId: 'run',
      status: 'succeeded',
    });
    assert.equal((await store.read('calls', 'one')).status, 'succeeded');
    assert.deepEqual(await readdir(root), ['calls']);
    await assert.rejects(store.write('../calls', 'one', {}));
    await assert.rejects(store.write('calls', '../escape', {}));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('fact publication retries a temporarily busy destination', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-facts-publication-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new FileFacts(root);
  await store.write('calls', 'one', { status: 'original' });
  const destination = join(root, 'calls', 'one.json');
  const originalRename = fs.promises.rename;
  const transientErrors = ['EPERM', 'EBUSY'];
  const mocked = t.mock.method(
    fs.promises,
    'rename',
    async (...args: Parameters<typeof rename>): Promise<void> => {
      const code =
        args[1] === destination ? transientErrors.shift() : undefined;
      if (code) throw Object.assign(new Error('destination busy'), { code });
      await originalRename(...args);
    },
  );
  syncBuiltinESMExports();
  try {
    await store.write('calls', 'one', { status: 'replacement' });
    assert.deepEqual(await store.read('calls', 'one'), {
      status: 'replacement',
    });
    assert.deepEqual(await readdir(join(root, 'calls')), ['one.json']);
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
});

for (const [code, attempts] of [
  ['EACCES', 1],
  ['EPERM', 7],
] as const) {
  test(`fact publication after ${code} preserves the previous record and removes temporary data`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'rsi-facts-publication-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const store = new FileFacts(root);
    await store.write('calls', 'one', { status: 'original' });
    const destination = join(root, 'calls', 'one.json');
    const originalRename = fs.promises.rename;
    const failure = Object.assign(new Error('publication failed'), { code });
    const mocked = t.mock.method(
      fs.promises,
      'rename',
      async (...args: Parameters<typeof rename>): Promise<void> => {
        if (args[1] === destination) throw failure;
        await originalRename(...args);
      },
    );
    syncBuiltinESMExports();
    try {
      await assert.rejects(
        store.write('calls', 'one', { status: 'replacement' }),
        (error) => error === failure,
      );
      assert.equal(mocked.mock.callCount(), attempts);
      assert.deepEqual(await store.read('calls', 'one'), {
        status: 'original',
      });
      assert.deepEqual(await readdir(join(root, 'calls')), ['one.json']);
    } finally {
      mocked.mock.restore();
      syncBuiltinESMExports();
    }
  });
}

test('fact writes preserve input snapshots and reject invalid JSON without replacing facts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-facts-snapshot-'));
  try {
    const store = new FileFacts(root);
    const value = { experimentId: 'alpha', nested: { status: 'original' } };
    const pending = store.write('calls', 'one', value);
    value.experimentId = 'beta';
    value.nested.status = 'mutated';
    await pending;
    await assert.rejects(
      store.write('calls', 'one', { invalid: Number.NaN }),
      /Expected finite JSON data/,
    );
    assert.deepEqual(await store.read('calls', 'one'), {
      experimentId: 'alpha',
      nested: { status: 'original' },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('fact scans are lazy and read current records from other store instances', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-facts-scan-'));
  try {
    const store = new FileFacts(root);
    await store.write('calls', 'a', { status: 'first' });
    await store.write('calls', 'b', { status: 'before' });
    await store.write('calls', 'c', { status: 'unread' });
    const reads: string[] = [];
    const read = store.read.bind(store);
    t.mock.method(store, 'read', async (kind: string, id: string) => {
      reads.push(id);
      return read(kind, id);
    });
    const iterator = store.scan('calls');
    assert.deepEqual(reads, []);
    assert.deepEqual((await iterator.next()).value, { status: 'first' });
    assert.deepEqual(reads, ['a']);
    await new FileFacts(root).write('calls', 'b', { status: 'after' });
    assert.deepEqual((await iterator.next()).value, { status: 'after' });
    await iterator.return(undefined);
    assert.deepEqual(reads, ['a', 'b']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('concurrent fact writers publish complete independent records', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-facts-concurrent-'));
  try {
    const stores = [new FileFacts(root), new FileFacts(root)];
    await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        stores[index % 2]!.write('calls', `call-${index}`, { index }),
      ),
    );
    const records = await stores[0]!.list('calls');
    assert.deepEqual(
      records
        .map((record) => record.index)
        .sort((a, b) => Number(a) - Number(b)),
      Array.from({ length: 12 }, (_, index) => index),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('file trees round-trip files above 32 MiB and totals above 128 MiB', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-large-store-'));
  try {
    const store = new FileArtifacts(join(root, 'store'));
    const input = join(root, 'input');
    await mkdir(input);
    const content = Buffer.alloc(32 * 1024 * 1024 + 1, 0xa5);
    const names = ['first.bin', 'second.bin', 'third.bin', 'fourth.bin'];
    for (const name of names) await writeFile(join(input, name), content);

    const ref = await store.capture(input);
    const output = join(root, 'output');
    await store.materialize(ref, output);

    assert.deepEqual((await readdir(output)).sort(), [...names].sort());
    for (const name of names)
      assert.ok((await readFile(join(output, name))).equals(content), name);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('file trees materialize more than 10000 files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-many-files-'));
  try {
    const store = new FileArtifacts(join(root, 'store'));
    const files = Array.from({ length: 10001 }, (_, index) => ({
      path: `${index}.txt`,
      mode: 0o644,
      base64: 'eA==',
    }));
    const ref = await store.putJson({ kind: 'file-tree', files });
    const output = join(root, 'output');
    await store.materialize(ref, output);

    assert.deepEqual(
      (await readdir(output)).sort(),
      files.map((file) => file.path).sort(),
    );
    assert.equal(await readFile(join(output, '0.txt'), 'utf8'), 'x');
    assert.equal(await readFile(join(output, '10000.txt'), 'utf8'), 'x');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('concurrent immutable writes publish complete data and materialization rejects malformed paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-publish-'));
  try {
    const store = new FileArtifacts(join(root, 'store'));
    const payload = { text: 'x'.repeat(100000) };
    const refs = await Promise.all(
      Array.from({ length: 8 }, () => store.putJson(payload)),
    );
    assert.equal(new Set(refs).size, 1);
    assert.deepEqual(await store.readJson(refs[0]), payload);
    const malicious = await store.putJson({
      kind: 'file-tree',
      files: [{ path: '../outside', mode: 420, base64: '' }],
    });
    await assert.rejects(
      store.materialize(malicious, join(root, 'out')),
      /path/,
    );
    const invalidBytes = await store.putJson({
      kind: 'file-tree',
      files: [
        { path: 'first.txt', mode: 0o644, base64: 'YQ==' },
        { path: 'second.txt', mode: 0o644, base64: 'invalid!' },
      ],
    });
    await assert.rejects(
      store.materialize(invalidBytes, join(root, 'partial')),
      /bytes/,
    );
    await assert.rejects(access(join(root, 'partial')), { code: 'ENOENT' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

for (const sameInput of [true, false]) {
  test(`concurrent named workspace publication ${sameInput ? 'reopens the winner' : 'rejects a different artifact'}`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'rsi-workspace-race-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const artifacts = new FileArtifacts(join(root, 'artifacts'));
    const workspaces = new FileWorkspaces(join(root, 'workspaces'), artifacts);
    const file = (path: string, content: string) => ({
      path,
      mode: 0o644,
      base64: Buffer.from(content).toString('base64'),
    });
    // Valid incoming artifacts may use a different entry order and modes than the host capture.
    const first = await artifacts.putJson({
      kind: 'file-tree',
      files: [file('z', 'first'), file('a', 'shared')],
    });
    const second = sameInput
      ? first
      : await artifacts.putJson({
          kind: 'file-tree',
          files: [file('z', 'second')],
        });
    const materialize = artifacts.materialize.bind(artifacts);
    let bothStaged!: () => void;
    const ready = new Promise<void>((resolve) => {
      bothStaged = resolve;
    });
    let staged = 0;
    t.mock.method(
      artifacts,
      'materialize',
      async (ref: string, directory: string) => {
        await materialize(ref, directory);
        if (++staged === 2) bothStaged();
        await ready;
      },
    );
    const results = await Promise.allSettled(
      [first, second].map((ref) => workspaces.create(ref, 'parent', 'same')),
    );
    const winner = await workspaces.read('same');
    if (sameInput) {
      assert.deepEqual(
        results,
        [winner, winner].map((value) => ({ status: 'fulfilled', value })),
      );
    } else {
      assert.equal(
        results.filter((result) => result.status === 'fulfilled').length,
        1,
      );
      const loser = results.find((result) => result.status === 'rejected');
      assert.match(
        String(loser?.reason),
        /Workspace recovery identity mismatch/,
      );
    }
    assert.deepEqual(await readdir(join(root, 'workspaces')), ['same']);
  });
}

test('streamed trees preserve canonical bytes, indexes and integrity across chunk boundaries', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-stream-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new FileArtifacts(join(root, 'store'));
  const input = join(root, 'in');
  await mkdir(input);
  const bytes = Buffer.alloc(8 * 1024 * 1024 + 2, 0xaf);
  await writeFile(join(input, 'a中'), bytes);
  await writeFile(join(input, 'b'), 'end');
  const ref = await store.capture(input);
  const indexed = await store.captureIndexed(input);
  assert.equal(indexed.treeRef, ref);
  const tree = await store.readJson(ref);
  assert.equal(await store.putJson(tree), ref);
  const members = await store.scanFileTree(ref, () => {});
  assert.equal(
    (await store.readFileTreeMember(ref, members[1]!, 3)).toString(),
    'end',
  );
  await store.materialize(ref, join(root, 'out'));
  assert.deepEqual(await readFile(join(root, 'out/a中')), bytes);
  const archive = join(root, 'store', ref.slice(9) + '.json');
  const file = await fs.promises.open(archive, 'r+');
  try {
    await file.write(Buffer.from('x'), 0, 1, 128);
  } finally {
    await file.close();
  }
  await assert.rejects(
    store.materialize(ref, join(root, 'changed')),
    /digest mismatch/,
  );
  await assert.rejects(store.capture(input), /collision/);
});

test('File-tree extensions before base64 preserve member bytes and mode on both restore paths', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'tree-extension-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new FileArtifacts(join(root, 'store'));
  for (const size of [3, 7 * 1024 * 1024]) {
    const bytes = Buffer.alloc(size, 0xab);
    const ref = await store.putJson({
      kind: 'file-tree',
      files: [
        {
          attribute: { base64: 'extra "quoted" metadata' },
          base64: bytes.toString('base64'),
          mode: 0o700,
          path: 'file',
        },
      ],
    });
    const directory = join(root, String(size));
    await store.materialize(ref, directory);
    const path = join(directory, 'file');
    assert.deepEqual(await readFile(path), bytes);
    if (process.platform !== 'win32')
      assert.equal((await fs.promises.stat(path)).mode & 0o777, 0o700);
  }
});
