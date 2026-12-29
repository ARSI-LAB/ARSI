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
import { RuntimeContext, type JsonObject } from '../../src/contracts/index.js';
import { createStrategyView } from '../../src/runtime/manager/strategy-facts.js';
import { restrictDerivedObservations } from '../../src/runtime/evolution/provenance.js';
import { matchesObservedStep } from '../../src/runtime/evolution/evidence-window.js';
import { FileFacts, FileArtifacts } from '../../src/runtime/storage/index.js';
import { ExperimentFiles } from '../../src/runtime/storage/experiments.js';
import { ExperimentRecords } from '../../src/runtime/storage/experiment-records.js';

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'managed-facts-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const experimentId = 'experiment';
  const store = new FileFacts(join(directory, 'facts'));
  const records = new ExperimentRecords(experimentId, store);
  const controller = new AbortController();
  const ctx = new RuntimeContext().extend({
    experimentId,
    callId: 'root',
    signal: controller.signal,
    facts: store,
    artifacts: new FileArtifacts(join(directory, 'artifacts')),
  });
  const paths: string[] = [];
  const view = (callId = 'root') =>
    createStrategyView(
      ctx.extend({ callId }),
      () => paths,
      { trainTaskIds: ['train'], testTaskIds: ['secret'] },
      records,
    );
  async function call(key: string, details: JsonObject = {}) {
    const record = {
      callId: key,
      experimentId,
      path: key,
      strategyCall: true,
      bindingId: 'worker',
      parentCallId: 'root',
      contractId: 'contract.worker',
      input: { taskId: 'train' },
      output: { count: 1, password: 'private' },
      stepPath: ['sample', 'score'],
      sessionId: 'first',
      status: 'succeeded',
      ...details,
    };
    await store.write('calls', key, record);
    return record;
  }
  return { paths, call, store, view, controller, experimentId };
}

test('Strategy filters before pagination, owner lookup and artifact reads, including held-out descendants', async (t) => {
  const { paths, call, store, view, controller, experimentId } =
    await fixture(t);
  const { facts, artifacts } = view();
  await call('a', { bindingId: '_official' });
  await call('b');
  await call('nested', { parentCallId: 'b', input: { taskId: 'secret' } });
  await call('c', { policySources: ['b'] });
  await call('d', { status: 'unknown' });
  await call('e', {
    bindingId: '_application',
    output: { candidateRef: 'chosen' },
  });
  const visible = await call('f');
  await call('g');
  await call('h');
  paths.push('a', 'b', 'c', 'd', 'e', 'f', 'g');
  await store.write('measurements', 'held', {
    experimentId,
    ref: 'held',
    callId: 'nested',
  });
  await store.write('measurements', 'visible', {
    experimentId,
    ref: 'visible',
    callId: 'f',
  });
  await store.write('candidates', 'chosen', { experimentId, ref: 'chosen' });
  await store.write('candidates', 'hidden', { experimentId, ref: 'hidden' });
  assert.deepEqual(
    (await facts.list('calls')).map((x) => x.callId),
    ['e', 'f', 'g'],
  );
  assert.deepEqual(
    (
      await facts.list('calls', {
        binding: 'worker',
        offset: 1,
        limit: 1,
        sessionId: 'first',
        step: 'sample/score',
      })
    ).map((x) => x.callId),
    ['g'],
  );
  assert.deepEqual((await facts.get('calls', 'f'))?.output, { count: 1 });
  assert.equal(await facts.get('calls', 'c'), undefined);
  assert.equal(await facts.get('calls', 'h'), undefined);
  assert.equal(await facts.get('candidates', 'hidden'), undefined);
  assert.equal((await facts.get('candidates', 'chosen'))?.ref, 'chosen');
  assert.equal(await facts.get('measurements', 'held'), undefined);
  assert.equal((await facts.get('measurements', 'visible'))?.ref, 'visible');
  assert.deepEqual(
    (await facts.list('measurements')).map((row) => row.ref),
    ['visible'],
  );
  await assert.rejects(
    facts.list('measurements', { offset: -1 }),
    /nonnegative/,
  );
  assert.equal(matchesObservedStep(visible, ['sample/score']), true);
  assert.equal(matchesObservedStep(visible, ['score']), false);
  assert.deepEqual(await artifacts.read(await artifacts.put({ x: 2 })), {
    x: 2,
  });
  const hidden = await view('nested').artifacts.put({ secret: 'never' });
  await assert.rejects(artifacts.read(hidden), /Unknown/);
  const pending = await view('h').artifacts.put({ ready: true });
  await assert.rejects(artifacts.read(pending), /Unknown/);
  paths.push('h');
  assert.deepEqual(await artifacts.read(pending), { ready: true });
  await assert.rejects(artifacts.read('artifact:' + 'a'.repeat(64)), /Unknown/);
  controller.abort(new Error('cancel'));
  await assert.rejects(facts.get('calls', 'f'), /cancel/);
  await assert.rejects(artifacts.put({}), /cancel/);
});

test('Strategy retains immutable artifact grants and mutable execution progress in experiment storage', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'strategy-storage-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const experimentId = 'experiment';
  const files = new ExperimentFiles(directory, experimentId);
  const context = new RuntimeContext().extend({
    experimentId,
    callId: 'root',
    facts: files,
    artifacts: files.artifacts,
    signal: new AbortController().signal,
  });
  const records = new ExperimentRecords(experimentId, files);
  const { artifacts } = createStrategyView(
    context,
    () => [],
    undefined,
    records,
  );
  const ref = await artifacts.put({ step: 3 });
  assert.deepEqual(await artifacts.read(ref), { step: 3 });
  for (const status of ['running', 'succeeded']) {
    await files.write('strategy-progress', experimentId, {
      experimentId,
      status,
    });
    await files.write('strategy-attempts', 'attempt-1', {
      experimentId,
      status,
    });
  }
  const recovered = new ExperimentFiles(directory, experimentId);
  assert.equal(
    (await recovered.read('strategy-progress', experimentId)).status,
    'succeeded',
  );
  assert.equal(
    (await recovered.list('strategy-attempts'))[0]?.status,
    'succeeded',
  );
  assert.equal(
    (await recovered.read('strategy-artifacts', ref)).callId,
    'root',
  );
});
test('derived branch, state, memory and prompt observations stay excluded after reloading records', async () => {
  const calls = ['judge', 'branch', 'state', 'memory', 'prompt'].map(
    (path, index, all) => ({
      path,
      callId: path,
      parentCallId: 'root',
      bindingId: index === 0 ? '_official' : path,
      policySources: index ? [all[index - 1]!] : [],
    }),
  );
  for (const kind of ['reflection', 'memory'] as const) {
    const blocked = new Set<string>();
    await restrictDerivedObservations(
      {
        context: new RuntimeContext(),
        kind,
      },
      structuredClone(calls),
      blocked,
      () => true,
    );
    assert.equal(blocked.size, calls.length);
  }
});
