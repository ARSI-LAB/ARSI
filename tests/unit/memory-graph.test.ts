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

import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ExperienceLibrary,
  browseLibrary,
} from '../../src/runtime/storage/experience-library.js';
import {
  writeExperience,
  removeExperience,
  MemoryReads,
} from '../../src/runtime/services/experience-graph.js';
import { parseMemoryWrite } from '../../src/runtime/services/experience-changes.js';
import type {
  Finding,
  MemoryChange,
} from '../../src/contracts/models/experience.js';

async function library(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'arsi-graph-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const lib = new ExperienceLibrary(directory);
  const read = (id: string) => lib.read((db) => lib.detail(db, id))!;
  const create = (
    topic: string,
    observations: Finding[],
    keywords?: string[],
  ) =>
    writeExperience(lib, new MemoryReads(), {
      topic,
      keywords,
      changes: observations.map((observation) => ({
        op: 'add_observation',
        observation,
      })),
    }).id;
  const session = (...ids: string[]) => {
    const reads = new MemoryReads();
    for (const id of ids) reads.remember(read(id));
    return reads;
  };
  const edit = (id: string, ...changes: MemoryChange[]) =>
    writeExperience(lib, session(id), { id, changes });
  const search = (q?: string, offset?: number) =>
    browseLibrary(directory, { q, offset }, true);
  return { lib, read, create, edit, search, session };
}

test('FTS ranks one finding before joint and topic hits, distinguishes punctuation and mixed units, and pages by topic', async (t) => {
  const { create, search } = await library(t);
  const a = create('Success', [
    {
      finding: '并发 8 workers OK',
      conditions: { hardware: 'A100', batch: '32GB' },
      advice: 'Measure latency.',
    },
  ]);
  const b = create(
    '并发参数',
    [{ finding: 'Failed 8 workers' }, { finding: 'Recovery' }],
    ['Parallel'],
  );
  const c = create('并发 workers', [{ finding: 'Read logs' }]);
  assert.deepEqual(
    search('并发 workers').items.map((item) => item.id),
    [a, b, c],
  );
  assert.match(
    search('parallel failed').items[0].summary,
    /Alias.*parallel.*Finding.*Failed/,
  );
  assert.match(search('A100').items[0].summary, /OK.*hardware=A100/);
  assert.match(search('latency').items[0].summary, /OK.*latency/);
  assert.equal(search('Failed Recovery').matches, 0);
  assert.equal(search('32 GB').items[0].id, a);
  assert.equal(search('100').matches, 0);
  for (const q of [
    '',
    '  ',
    '!!!',
    'OR',
    '"*"',
    'NOT',
    '???',
    '发并',
    '并-发',
    '并发8workersOK',
  ])
    assert.equal(search(q).matches, 0, q);
  assert.equal(search('并发8workers').matches, 1);
  assert.equal(search('并发8 Workers').matches, 1);
  assert.equal(search('workers workers').matches, 3);
  assert.equal(search('并').matches, 3);
  for (let n = 0; n < 3; n++)
    create('Extra ' + n, [{ finding: 'Additional example' }]);
  assert.equal(search().items.length, 5);
  assert.equal(search(undefined, 5).items.length, 1);
  assert.equal(search(undefined, 10).items.length, 0);
});

test('Editing different observations commutes, conflicting edits and stale material checks roll back the complete write', async (t) => {
  const { read, lib, create, search, session } = await library(t);
  const id = create('Versions', [{ finding: 'one' }, { finding: 'two' }]);
  const [a, b] = read(id).observations;
  const x = session(id),
    y = session(id),
    z = session(id);
  writeExperience(lib, x, {
    id,
    changes: [
      {
        op: 'update_observation',
        observationId: a.id,
        set: { advice: 'Use one' },
      },
    ],
  });
  writeExperience(lib, y, {
    id,
    changes: [
      {
        op: 'update_observation',
        observationId: b.id,
        set: { finding: 'second' },
      },
    ],
  });
  const after = read(id);
  assert.equal(after.observations[0].advice, 'Use one');
  assert.equal(after.observations[1].finding, 'second');
  const change: MemoryChange = {
    op: 'update_topic',
    set: { topic: 'Should roll back' },
  };
  assert.throws(
    () =>
      writeExperience(lib, z, {
        id,
        changes: [
          change,
          {
            op: 'update_observation',
            observationId: a.id,
            set: { finding: 'other' },
          },
        ],
      }),
    /changed/,
  );
  assert.throws(
    () =>
      writeExperience(lib, session(id), { id, changes: [change] }, () => {
        throw new Error('changed source');
      }),
    /changed source/,
  );
  assert.deepEqual(read(id), after);
  assert.equal(search('should').matches, 0);
  assert.equal(search('two').matches, 0);
  assert.throws(
    () => writeExperience(lib, z, { id, changes: [change] }),
    /Read topic/,
  );
  assert.throws(
    () =>
      parseMemoryWrite(
        {
          topic: 'Self',
          changes: [
            {
              op: 'add_observation',
              observation: { id: 'bad', finding: 'text' },
            },
          ],
        },
        false,
      ),
    /Unexpected field/,
  );
  assert.throws(
    () =>
      parseMemoryWrite(
        { id, changes: [{ op: 'merge_experience', fromId: 'other' }] },
        false,
      ),
    /Organizer/,
  );
});

test('Organizer merges incoming and outgoing edges atomically and preserves observations, timestamps and evidence on split', async (t) => {
  const { read, lib, create, edit, search, session } = await library(t);
  const ref = lib.saveMaterial({
    view: 'execution',
    name: 'build',
    text: 'ok',
  });
  const source = create(
    'Old topic',
    [{ finding: 'earlier', evidence: [ref] }],
    ['alias'],
  );
  const target = create('Target', [{ finding: 'later' }]);
  const neighbor = create('Neighbor', [{ finding: 'extra' }]);
  const stale = session(source, target);
  const link = (to: string, reason: string): MemoryChange => ({
    op: 'upsert_relation',
    to,
    reason,
  });
  edit(neighbor, link(source, 'details'), link(target, 'another reason'));
  edit(source, link(neighbor, 'related'), link(target, 'duplicate'));
  edit(target, link(source, 'obsolete'));
  const merge = {
    id: target,
    changes: [{ op: 'merge_experience' as const, fromId: source }],
  };
  assert.throws(() => writeExperience(lib, stale, merge), /changed/);
  assert.throws(
    () => writeExperience(lib, session(source, target), merge),
    /Conflicting/,
  );
  const original = read(source).observations[0];
  assert.equal(read(target).observations.length, 1);
  edit(neighbor, link(target, 'details'));
  writeExperience(lib, session(source, target), merge);
  assert.equal(read(source), null);
  assert.equal(search('alias').items[0].id, target);
  const result = read(target);
  assert.deepEqual(result.observations[1], original);
  assert.equal(result.relations.length, 1);
  assert.equal(result.incoming.length, 1);
  assert.equal(read(neighbor).relations[0].to, target);
  const { id } = writeExperience(lib, session(target), {
    topic: 'Split',
    changes: [
      { op: 'move_observation', fromId: target, observationId: original.id },
    ],
  });
  assert.deepEqual(read(id).observations[0], original);
  assert.equal(search('earlier').items[0].id, id);
  removeExperience(lib, session(id), id);
  assert.equal(search('earlier').matches, 0);
  assert.equal(lib.material(ref).text, 'ok');
  removeExperience(lib, session(target), target);
  assert.deepEqual(read(neighbor).relations, []);
});
