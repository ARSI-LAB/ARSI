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
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileFacts } from '../../src/runtime/storage/index.js';
import { StrategyHead } from '../../src/runtime/policy/strategy-head.js';

test('one durable publication pairs a revision with migrated state and consumes only its own submission', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'arsi-head-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const facts = new FileFacts(dir);
  const head = () => StrategyHead.open(facts, 'exp');
  const first = await head();
  const r0 = {
    revision: 'R0',
    state: { n: 1 },
    bindings: {},
    delivered: [],
    completed: 0,
  };
  await first.save(r0);
  await first.submit({
    id: 'p1',
    parent: 'R0',
    revision: 'R1',
    sourceRef: 'artifact:r1',
  });
  const again = await head();
  assert.equal(again.pending?.id, 'p1');
  assert.equal(again.active?.revision, 'R0');
  await assert.rejects(
    again.submit({
      id: 'p2',
      parent: 'R0',
      revision: 'R2',
      sourceRef: 'artifact:r2',
    }),
    /pending/i,
  );
  await again.save({ ...r0, state: { n: 5 }, completed: 1 });
  const write = facts.write.bind(facts);
  let failBefore = true;
  facts.write = async (...args) => {
    if (failBefore) throw new Error('before');
    await write(...args);
    throw new Error('lost confirmation');
  };
  const migrated = {
    ...r0,
    revision: 'R1',
    state: { n: 5, b: true },
    completed: 1,
  };
  await assert.rejects(again.activate('p1', migrated), /before/);
  assert.deepEqual((await head()).active?.state, { n: 5 });
  assert.equal((await head()).pending?.id, 'p1');
  failBefore = false;
  await again.activate('p1', migrated);
  const latest = await head();
  assert.deepEqual(latest.active, migrated);
  assert.equal(latest.pending, undefined);
  await assert.rejects(latest.activate('p1', migrated), /pending/i);
  await latest.rollback();
  assert.deepEqual((await head()).active, {
    ...r0,
    state: { n: 5 },
    completed: 1,
  });
});
test('a lost submit confirmation is reconciled by proposal identity and exact contents', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'arsi-submit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const facts = new FileFacts(dir);
  const head = await StrategyHead.open(facts, 'exp');
  await head.save({
    revision: 'r0',
    state: {},
    bindings: {},
    delivered: [],
    completed: 0,
  });
  const write = facts.write.bind(facts);
  let writes = 0;
  facts.write = async (...args) => {
    writes++;
    await write(...args);
    throw new Error('lost acknowledgement');
  };
  const proposal = {
    id: 'p1',
    revision: 'r1',
    parent: 'r0',
    sourceRef: 'artifact:1',
  };
  await head.submit(proposal);
  const restored = await StrategyHead.open(facts, 'exp');
  await restored.submit(proposal);
  assert.equal(writes, 1);
  assert.deepEqual(restored.submission('p1'), proposal);
  await assert.rejects(
    restored.submit({ ...proposal, sourceRef: 'artifact:2' }),
    /pending/,
  );
  await restored.reject('p1', 'rejected');
  assert.equal((await StrategyHead.open(facts, 'exp')).pending, undefined);
});

test('working snapshots reject non-JSON state, stale submissions and unrelated checkpoints', async () => {
  const store = new StrategyHead(undefined, async () => {});
  const active = {
    revision: 'R0',
    state: {},
    bindings: {},
    delivered: [],
    completed: 0,
  };
  await store.save(active);
  await assert.rejects(store.save({ ...active, state: { score: NaN } }));
  await assert.rejects(store.save({ ...active, revision: 'different' }));
  await assert.rejects(
    store.submit({ id: 'bad', parent: 'old', revision: 'new', sourceRef: 'x' }),
  );
  assert.deepEqual(store.active, active);
});
