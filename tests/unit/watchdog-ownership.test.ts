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
import { mkdir, rm, utimes } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { atomic } from '../../src/runtime/storage/index.js';
import test from 'node:test';
import { lock } from 'proper-lockfile';
import { cleanupExperiment } from '../../src/entries/cli/cleanup.js';
import {
  acquireResourceGate,
  blockingExperiments,
} from '../../src/runtime/evolution/exclusion.js';
import { ExperimentInUseError } from '../../src/runtime/manager/cleanup.js';
import {
  executionLockPath,
  executionLockTiming,
  watchdogLockPath,
} from '../../src/runtime/manager/execution-lock.js';
import { managerFixture } from '../helpers/manager-fixture.js';

test('guardian ownership excludes explicit cleanup between workers and permits previews', async (t) => {
  const requests: boolean[] = [];
  const f = await managerFixture(async () => ({}), {
    driverEvents: (events) =>
      events.on('rsi/cleanup', ({ dryRun }) => {
        requests.push(dryRun);
        return [{ key: 'resource', status: dryRun ? 'preview' : 'complete' }];
      }),
  });
  t.after(f.dispose);
  await f.run();
  const { manager } = f;
  const pending = { experimentId: 'test', status: 'unconfirmed' };
  await manager.facts.write('cleanup', 'test', pending);
  const guardian = watchdogLockPath(manager.directory, 'test');
  await mkdir(dirname(guardian), { recursive: true });
  const release = await lock(guardian, {
    realpath: false,
    ...executionLockTiming,
  });
  const clean = (dryRun: boolean) =>
    cleanupExperiment(manager, 'test', dryRun, new AbortController().signal);
  try {
    await assert.rejects(clean(false), ExperimentInUseError);
    await assert.rejects(
      manager.reconcileCleanup('test'),
      ExperimentInUseError,
    );
    assert.deepEqual(await manager.facts.read('cleanup', 'test'), pending);
    assert.equal((await clean(true)).results[0].status, 'preview');
    assert.deepEqual(requests, [true]);
  } finally {
    await release();
  }
  assert.equal((await clean(false)).results[0].status, 'complete');
  assert.deepEqual(requests, [true, false]);
  await manager.reconcileCleanup('test');
  assert.equal(
    (await manager.facts.read('cleanup', 'test')).status,
    'reconciled',
  );
});

test('source application ignores an expired guardian only after worker and cleanup settle', async (t) => {
  const f = await managerFixture(async () => ({}));
  t.after(f.dispose);
  const { directory, facts } = f.manager;
  const guardian = watchdogLockPath(directory, 'test') + '.lock';
  const worker = executionLockPath(directory, 'test') + '.lock';
  await mkdir(guardian, { recursive: true });
  const blockers = async () => {
    const gate = await acquireResourceGate(directory);
    try {
      return await blockingExperiments(directory, facts);
    } finally {
      await gate.release();
    }
  };
  const fresh = new Date(Date.now() - executionLockTiming.stale / 2);
  await utimes(guardian, fresh, fresh);
  assert.deepEqual(await blockers(), ['test']);
  const expired = new Date(Date.now() - executionLockTiming.stale - 1000);
  await utimes(guardian, expired, expired);
  assert.deepEqual(await blockers(), []);
  await facts.write('watchdog-startups', 'test', {
    id: 'test',
    status: 'cancelled',
  });
  assert.deepEqual(await blockers(), []);
  const foreign = { experimentId: 'other', status: 'succeeded' };
  await assert.rejects(
    facts.write('cleanup', 'test', foreign),
    /another experiment/,
  );
  // Simulate a damaged receipt bypassing the writer's ownership check.
  await atomic(
    join(directory, 'experiments', 'test', 'runtime', 'cleanup.json'),
    foreign,
  );
  assert.deepEqual(await blockers(), ['test']);
  await facts.write('cleanup', 'test', {
    experimentId: 'test',
    status: 'succeeded',
  });
  assert.deepEqual(await blockers(), []);
  const wrongOwner = { id: 'other', status: 'succeeded' };
  await assert.rejects(
    facts.write('experiments', 'test', wrongOwner),
    /another experiment/,
  );
  const read = facts.read.bind(facts);
  const corrupt = t.mock.method(
    facts,
    'read',
    async (kind: string, key: string) =>
      kind === 'experiments' && key === 'test' ? wrongOwner : read(kind, key),
  );
  assert.deepEqual(await blockers(), ['test']);
  corrupt.mock.restore();
  await facts.write('experiments', 'test', { id: 'test', status: 'succeeded' });
  assert.deepEqual(await blockers(), []);
  await mkdir(worker, { recursive: true });
  assert.deepEqual(await blockers(), ['test']);
  await utimes(worker, expired, expired);
  assert.deepEqual(await blockers(), ['test']);
  await rm(worker, { recursive: true });
  await facts.write('cleanup', 'test', {
    experimentId: 'test',
    status: 'unconfirmed',
  });
  assert.deepEqual(await blockers(), ['test']);
  await facts.write('cleanup', 'test', {
    experimentId: 'test',
    status: 'reconciled',
  });
  await facts.write('experiments', 'test', { id: 'test', status: 'running' });
  assert.deepEqual(await blockers(), ['test']);
});
