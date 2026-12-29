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
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { ExperienceLibrary } from '../../src/runtime/storage/experience-library.js';
import {
  MemoryReads,
  writeExperience,
} from '../../src/runtime/services/experience-edits.js';
import {
  exportMemory,
  importMemory,
  snapshotLibrary,
  importBundle,
} from '../../src/runtime/services/memory-transfer.js';
import { MemorySync } from '../../src/runtime/services/memory-sync.js';
import { mergeMemory } from '../../src/runtime/services/memory-merge.js';
import {
  checkShared,
  checkSharedBranch,
} from '../../src/runtime/storage/memory-git.js';

async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'arsi-transfer-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const one = new ExperienceLibrary(root, 'one'),
    two = new ExperienceLibrary(root, 'two');
  const ref = one.saveMaterial({
    name: 'build',
    view: 'execution',
    text: 'Full log 完整日志\n'.repeat(100),
  });
  const {
    id,
    observationIds: [x, y],
  } = writeExperience(one, new MemoryReads(), {
    topic: 'Performance',
    changes: [
      {
        op: 'add_observation',
        observation: { finding: 'first', evidence: [ref] },
      },
      {
        op: 'add_observation',
        observation: { finding: 'second', evidence: [ref] },
      },
    ],
  });
  one.saveMaterial({ name: 'unreferenced', view: 'training', text: 'private' });
  const edit = (
    lib: ExperienceLibrary,
    observationId: string,
    finding: string,
  ) => {
    const reads = new MemoryReads();
    reads.remember(lib.read((db) => lib.detail(db, id))!);
    writeExperience(lib, reads, {
      id,
      changes: [{ op: 'update_observation', observationId, set: { finding } }],
    });
  };
  return { root, one, two, ref, id, x, y, edit };
}
test('Local writes, offline transfer and Git merge agree on accented topic names', async (t) => {
  const { one, two } = await setup(t);
  const add = (topic: string) =>
    writeExperience(one, new MemoryReads(), {
      topic,
      changes: [{ op: 'add_observation', observation: { finding: topic } }],
    });
  add('État');
  add('état');
  assert.throws(() => add('ÉTAT'), /already exists/);
  const bundle = snapshotLibrary(one);
  importBundle(two, bundle, true);
  assert.deepEqual(snapshotLibrary(two), bundle);
  const merged = mergeMemory([], [], bundle.experiences);
  assert.equal(merged.conflicts.length, 0);
  assert.equal(merged.items.length, 3);
});

test('Offline transfer validates complete versions, retains categories and leaves earlier snapshots readable', async (t) => {
  const { one, two, root, ref, x, edit } = await setup(t);
  one.write((state) => {
    state.categories = ['Evaluation', 'Troubleshooting & Recovery'];
  });
  const file = join(root, 'bundle.json');
  await exportMemory(one, file);
  const data = snapshotLibrary(one);
  assert.deepEqual(Object.keys(data.materials), [ref]);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), data);

  assert.equal((await importMemory(two, file)).changed, true);
  assert.equal((await importMemory(two, file)).changed, false);
  const pinned = two.head().version;
  assert.ok(pinned);
  edit(two, x, 'local change');
  assert.throws(() => importBundle(two, data), /Conflicting/);
  const before = snapshotLibrary(two);
  await writeFile(
    file,
    JSON.stringify({
      ...data,
      materials: { [ref]: { ...data.materials[ref], text: 'forged' } },
    }),
  );
  await assert.rejects(importMemory(two, file, true), /hash mismatch/);
  assert.throws(
    () => importBundle(two, { ...data, materials: {} }, true),
    /Missing material/,
  );
  assert.throws(
    () =>
      importBundle(
        two,
        { ...data, experiences: [...data.experiences, ...data.experiences] },
        true,
      ),
    /Duplicate/,
  );
  assert.deepEqual(snapshotLibrary(two), before);
  importBundle(two, data, true);
  assert.deepEqual(snapshotLibrary(two), data);
  assert.deepEqual(two.snapshot(pinned).categories, data.categories);
  assert.deepEqual(two.snapshot(pinned).topics, data.experiences);
  assert.deepEqual(two.head().receipts, {});
  await writeFile(
    file,
    JSON.stringify({
      experiences: data.experiences.map((item) => ({ ...item, relations: [] })),
      materials: data.materials,
    }),
  );
  assert.equal((await importMemory(two, file)).changed, false);
  for (const url of [
    'https://token@host/repo',
    'https://host/repo?key=value',
    'ext::run',
    '--bad',
  ])
    assert.throws(() => checkShared(url));
});

test('Memory sharing accepts literal short branch names only', () => {
  for (const branch of ['arsi-memory', 'team/v1.2', 'memory/团队-1'])
    assert.equal(checkSharedBranch(branch), branch);
  for (const branch of [
    '',
    'HEAD',
    '@',
    'refs/tags/release',
    '-bad',
    '/bad',
    'bad/',
    'a//b',
    'a/.hidden',
    'a.lock/b',
    'a..b',
    'a.',
    'a@{1}',
    'a b',
    'a\nb',
    'a\\b',
    'a:b',
    'a~b',
    'a^b',
    'a?b',
    'a*b',
    'a[b',
  ])
    assert.throws(() => checkSharedBranch(branch), /memory\.sharedBranch/);
});

test('Git sync keeps branches independent and binds each library to one target', async (t) => {
  const { root, one, two } = await setup(t);
  const remote = join(root, 'shared.git');
  const git = (...args: string[]) =>
    execFileSync('git', ['--git-dir', remote, ...args], {
      encoding: 'utf8',
      windowsHide: true,
    }).trim();
  git('init', '--bare', '-q', remote);
  const sync = (lib: ExperienceLibrary, branch?: string) =>
    new MemorySync(lib, remote, 262144, branch);
  const original = sync(one);
  await original.pull();
  assert.equal(await original.publish(), 'pushed');
  const originalHead = git('rev-parse', 'refs/heads/arsi-memory');
  // An explicit default must also work with the original repository-only binding.
  const explicit = sync(one, 'arsi-memory');
  await explicit.pull();
  assert.equal(await explicit.publish(), 'unchanged');

  const branch = 'memory/team-a';
  const team = sync(two, branch);
  await team.pull();
  assert.deepEqual(snapshotLibrary(two).experiences, []);
  const ref = two.saveMaterial({
    name: 'team log',
    view: 'execution',
    text: 'team only',
  });
  writeExperience(two, new MemoryReads(), {
    topic: 'Team',
    changes: [
      {
        op: 'add_observation',
        observation: { finding: 'team result', evidence: [ref] },
      },
    ],
  });
  assert.equal(await team.publish(), 'pushed');
  const fresh = new ExperienceLibrary(root, 'fresh');
  const reader = sync(fresh, branch);
  await reader.pull();
  assert.deepEqual(snapshotLibrary(fresh), snapshotLibrary(two));
  assert.equal(await reader.publish(), 'unchanged');
  const teamHead = git('rev-parse', 'refs/heads/' + branch);
  assert.notEqual(teamHead, originalHead);
  assert.equal(git('rev-list', '--count', teamHead), '1');

  await assert.rejects(
    sync(one, branch).pull(),
    /different shared repository or branch/,
  );
  await assert.rejects(
    sync(two).pull(),
    /different shared repository or branch/,
  );
  await assert.rejects(
    sync(two, 'memory/team-b').pull(),
    /different shared repository or branch/,
  );
  await original.pull();
  assert.equal(await original.publish(), 'unchanged');
  assert.equal(git('rev-parse', 'refs/heads/arsi-memory'), originalHead);
  assert.equal(git('rev-parse', 'refs/heads/' + branch), teamHead);
  assert.deepEqual(
    git('for-each-ref', '--format=%(refname:short)', 'refs/heads').split(
      /\r?\n/,
    ),
    ['arsi-memory', branch],
  );
});

test(
  'Git sync publishes only referenced files, preserves local edits, retries stale heads and defers conflicts',
  { timeout: 120000 },
  async (t) => {
    const { root, one, two, ref, id, x, y, edit } = await setup(t);
    const remote = join(root, 'bare.git');
    const git = (...args: string[]) =>
      execFileSync('git', args, { encoding: 'utf8', windowsHide: true }).trim();
    git('init', '--bare', '-q', remote);
    const sync = (lib: ExperienceLibrary, max = 262144) =>
      new MemorySync(lib, remote, max);
    const small = sync(one, 32);
    await small.pull();
    await assert.rejects(small.publish(), /Push paused/);
    assert.equal(git('--git-dir', remote, 'branch', '--list'), '');
    const first = sync(one);
    await first.pull();
    assert.equal(await first.publish(), 'pushed');
    assert.deepEqual(
      git(
        '--git-dir',
        remote,
        'ls-tree',
        '-r',
        '--name-only',
        'arsi-memory',
      ).split(/\r?\n/),
      [
        'catalog/index.json',
        'evidence/' + ref + '.json',
        'experiences/' + id + '.json',
      ],
    );
    assert.equal(
      git('--git-dir', remote, 'rev-list', '--count', 'arsi-memory'),
      '1',
    );
    const fromRemote = sync(two, 32);
    await fromRemote.pull();
    assert.equal(fromRemote.warnings.length, 1);
    assert.deepEqual(snapshotLibrary(two), snapshotLibrary(one));
    assert.throws(() => importBundle(two, snapshotLibrary(one), true), /bound/);
    const left = sync(one);
    await left.pull();
    edit(one, x, 'local x');
    edit(two, y, 'remote y');
    await left.publish();
    assert.equal(await fromRemote.publish(), 'pushed');
    const both = sync(one);
    await both.pull();
    assert.deepEqual(
      snapshotLibrary(one).experiences[0].observations.map((o) => o.finding),
      ['local x', 'remote y'],
    );
    assert.equal(await both.publish(), 'unchanged');
    edit(one, x, 'left version');
    edit(two, x, 'right version');
    const right = sync(two);
    await right.pull();
    await right.publish();
    const conflict = sync(one);
    await conflict.pull();
    assert.equal(conflict.conflicts.size, 1);
    assert.equal(await conflict.publish(), 'skipped');
    conflict.resolve([...conflict.conflicts.keys()][0], 'remote');
    assert.equal(
      snapshotLibrary(one).experiences[0].observations.find(
        (obs) => obs.id === x,
      )?.finding,
      'right version',
    );
    await conflict.publish();
    const reads = new MemoryReads();
    reads.remember(one.read((db) => one.detail(db, id))!);
    writeExperience(one, reads, {
      id,
      changes: [
        { op: 'update_observation', observationId: x, removeEvidence: [ref] },
      ],
    });
    const kept = snapshotLibrary(one);
    assert.deepEqual(Object.keys(kept.materials), [ref]);
    assert.equal(
      kept.experiences[0].observations.find((item) => item.id === x)?.evidence,
      undefined,
    );
    reads.remember(one.read((db) => one.detail(db, id))!);
    writeExperience(one, reads, {
      id,
      changes: [
        { op: 'update_observation', observationId: y, removeEvidence: [ref] },
      ],
    });
    assert.deepEqual(
      Object.keys(snapshotLibrary(one).materials),
      [],
      'Last local material reference was removed.',
    );
    const prune = sync(one);
    await prune.pull();
    assert.deepEqual(
      Object.keys(snapshotLibrary(one).materials),
      [],
      'Pull preserved the local removal.',
    );
    assert.equal(await prune.publish(), 'pushed');
    assert.equal(
      git('--git-dir', remote, 'ls-tree', '-r', '--name-only', 'arsi-memory'),
      'catalog/index.json\nexperiences/' + id + '.json',
    );
    assert.match(
      git(
        '--git-dir',
        remote,
        'show',
        'arsi-memory^:evidence/' + ref + '.json',
      ),
      /完整日志/,
    );
    await assert.rejects(
      new MemorySync(one, join(root, 'other.git'), 100).pull(),
      /different shared/,
    );
  },
);

test('Git merge compares ownership and content independently of order and timestamps', async (t) => {
  const { one } = await setup(t);
  const base = snapshotLibrary(one).experiences;
  const remote = structuredClone(base);
  remote[0].observations[0].updatedAt = '2099-01-01T00:00:00.000Z';
  remote[0].observations.reverse();
  const result = mergeMemory(base, base, remote);
  assert.equal(result.conflicts.length, 0);
  assert.equal(
    result.items[0].observations[0].updatedAt,
    '2099-01-01T00:00:00.000Z',
  );
  remote[0].observations[0].finding = 'changed';
  assert.equal(mergeMemory(base, [], remote).conflicts.length, 1);
  const local = structuredClone(base);
  local[0].observations.shift();
  const other = structuredClone(base);
  other[0].observations.pop();
  assert.equal(mergeMemory(base, local, other).conflicts.length, 1);
});
