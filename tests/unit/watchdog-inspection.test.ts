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
import test from 'node:test';
import { runCommand } from '../../src/entries/cli/commands.js';
import {
  incidentReceipts,
  interruptedAttempts,
  interruptedCalls,
  passedInterruptedCalls,
  saveIncident,
} from '../../src/runtime/watchdog/records.js';
import { managerFixture } from '../helpers/manager-fixture.js';

test('process exit evidence includes nested non-Agent receipts and their unfinished parent', async (t) => {
  const f = await managerFixture(async () => ({}));
  t.after(f.dispose);
  const { facts } = f.manager;
  const parent = {
    experimentId: 'test',
    callId: 'parent',
    parentCallId: 'root',
    path: 'steps/drive',
    status: 'running',
  };
  const child = {
    experimentId: 'test',
    callId: 'evaluator',
    parentCallId: 'parent',
    contractId: 'contract.evaluator',
    status: 'unknown',
  };
  for (const receipt of [
    parent,
    child,
    { ...child, callId: 'completed', status: 'succeeded' },
    { ...child, callId: 'foreign', experimentId: 'other' },
  ])
    await facts.write('calls', receipt.callId, receipt);
  const ids = await interruptedCalls(facts, 'test');
  assert.deepEqual(ids.sort(), ['evaluator', 'parent']);
  const attempts = await interruptedAttempts(facts, [...ids, 'completed']);
  assert.deepEqual(attempts, { parent: 'parent', evaluator: 'evaluator' });
  await facts.write('calls', 'parent', {
    ...parent,
    status: 'succeeded',
    attemptId: 'next',
  });
  assert.equal(await passedInterruptedCalls(facts, attempts), false);
  await facts.write('calls', 'evaluator', { ...child, status: 'succeeded' });
  assert.equal(await passedInterruptedCalls(facts, attempts), false);
  await facts.write('calls', 'evaluator', {
    ...child,
    status: 'succeeded',
    attemptId: 'next',
  });
  assert.equal(await passedInterruptedCalls(facts, attempts), true);
});

test('CLI lists a startup-only experiment and shows the blocked diagnosis with or without --checkpoint', async (t) => {
  const f = await managerFixture(async () => ({}));
  t.after(f.dispose);
  const { manager } = f;
  const command = async (...args: string[]) => {
    const result = await runCommand(args, {
      signal: new AbortController().signal,
      openRuntime: async () => ({
        manager,
        registry: manager.options.registry,
        context: manager.context,
        dispose: f.dispose,
      }),
      releaseRuntime: f.dispose,
    });
    assert.equal(result.exitCode, 0);
    return JSON.parse(result.stdout!);
  };
  const startup = {
    id: 'startup',
    recipeId: 'fixture',
    status: 'unconfirmed',
    startedAt: new Date().toISOString(),
    recipe: { policy: { id: 'test.policy' }, watchdog: { mode: 'basic' } },
  };
  await manager.facts.write('watchdog-startups', startup.id, startup);
  const reason = 'Cannot confirm whether the external job was submitted';
  await saveIncident(manager.facts, startup.id, {
    id: 'diagnosis',
    at: startup.startedAt,
    mode: 'basic',
    trigger: 'process-exit',
    detail: 'Worker exited before initialization',
    decision: 'blocked',
    outcome: 'blocked',
    reason,
    settings: 'private-settings-directory',
  });
  assert.deepEqual(await command('list'), [startup]);
  for (const flags of [[], ['--checkpoint']]) {
    const detail = await command('show', startup.id, ...flags);
    assert.equal(detail.status, 'unconfirmed');
    assert.equal(detail.watchdog[0].outcome, 'blocked');
    assert.equal(detail.watchdog[0].reason, reason);
    assert.equal('settings' in detail.watchdog[0], false);
  }
  await assert.rejects(manager.get(startup.id), { code: 'ENOENT' });
  const completed = {
    id: startup.id,
    status: 'succeeded',
    output: { score: 1 },
  };
  await manager.facts.write('experiments', startup.id, completed);
  assert.deepEqual(await command('list'), [completed]);
  assert.deepEqual(
    await command('show', startup.id, '--checkpoint'),
    completed,
  );
});

test('diagnosis correlates the exact parent and instance without exposing call payloads', async (t) => {
  const f = await managerFixture(async () => ({}));
  t.after(f.dispose);
  const store = f.manager.records('test');
  const parent = {
    bindingId: 'evaluator',
    status: 'succeeded',
    output: { privateText: 'sensitive', measurementRef: 'measurement-1' },
  };
  await store.write('calls', 'evaluate', parent);
  await store.write('measurements', 'measurement-1', {
    experimentId: 'test',
    callId: 'evaluate',
    ref: 'measurement-1',
    status: 'failed',
    coverage: 'none',
    metrics: { secretData: 'sensitive' },
  });
  const application = {
    bindingId: '_application',
    parentCallId: 'evaluate',
    input: { instanceId: 'one', password: 'private-value' },
  };
  await store.write('calls', 'acquire', {
    ...application,
    path: 'acquire',
    status: 'failed',
    error: 'startup timed out private-value secret',
  });
  await store.write('calls', 'release', {
    ...application,
    path: 'release',
    status: 'succeeded',
  });
  await store.write('calls', 'other', {
    ...application,
    path: 'release',
    input: { instanceId: 'two' },
    status: 'unknown',
  });
  await store.write('calls', 'evaluate', {
    ...parent,
    attemptId: 'retry',
    status: 'running',
  });
  await store.write('calls', 'next', {
    ...application,
    path: 'release',
    status: 'unknown',
  });
  const index = await store.index!();
  const evidence = await incidentReceipts(
    index,
    store,
    'test',
    ['acquire', 'missing'],
    (s) => s.replace('secret', '[masked]'),
  );
  assert.deepEqual(evidence, [
    {
      callId: 'acquire',
      attemptId: 'acquire',
      bindingId: '_application',
      status: 'failed',
      errorPreview: 'startup timed out [REDACTED] [masked]',
      parent: {
        callId: 'evaluate',
        attemptId: 'evaluate',
        bindingId: 'evaluator',
        status: 'succeeded',
        measurement: {
          ref: 'measurement-1',
          status: 'failed',
          coverage: 'none',
        },
      },
      release: {
        callId: 'release',
        attemptId: 'release',
        bindingId: '_application',
        status: 'succeeded',
      },
    },
    { callId: 'missing', unavailable: true },
  ]);
  assert.deepEqual(
    await incidentReceipts(index, store, 'other', ['acquire'], (s) => s),
    [{ callId: 'acquire', unavailable: true }],
  );
});

test('diagnosis preserves a failed evaluation receipt when its partial measurement is unavailable', async (t) => {
  const f = await managerFixture(async () => ({}));
  t.after(f.dispose);
  const store = f.manager.records('test');
  await store.write('calls', 'evaluate', {
    bindingId: 'evaluator',
    status: 'failed',
    error: 'SDK interrupted',
    measurementRef: 'measurement-failed',
  });
  await store.write('measurements', 'measurement-failed', {
    ref: 'measurement-failed',
    experimentId: 'test',
    callId: 'evaluate',
    status: 'failed',
    coverage: 'partial',
    metrics: { privateValue: 123 },
  });
  const index = await store.index!();
  const evidence = () =>
    incidentReceipts(index, store, 'test', ['evaluate'], (s) => s);
  const [result] = await evidence();
  assert.deepEqual(result?.measurement, {
    ref: 'measurement-failed',
    status: 'failed',
    coverage: 'partial',
  });
  const read = store.read.bind(store);
  store.read = async (kind, id) => {
    if (kind === 'measurements')
      throw new Error('Missing committed measurement', {
        cause: Object.assign(new Error('missing'), { code: 'ENOENT' }),
      });
    return read(kind, id);
  };
  const [missing] = await evidence();
  assert.equal(missing?.errorPreview, 'SDK interrupted');
  assert.deepEqual(missing?.measurement, {
    ref: 'measurement-failed',
    unavailable: true,
  });
  store.read = async () => {
    throw new Error('Unexpected store failure');
  };
  await assert.rejects(evidence(), /Unexpected store failure/);
});

test('diagnosis ignores mismatched historical releases and private output fields', async (t) => {
  const f = await managerFixture(async () => ({}));
  t.after(f.dispose);
  const store = f.manager.records('test');
  await store.write('calls', 'evaluate', {
    bindingId: 'evaluator',
    status: 'succeeded',
    output: { private: true, measurementRef: 'private-ref' },
  });
  await store.write('measurements', 'private-ref', {
    experimentId: 'test',
    ref: 'private-ref',
    callId: 'evaluate',
    status: 'failed',
    coverage: 'none',
  });
  const application = {
    bindingId: '_application',
    parentCallId: 'evaluate',
    input: { instanceId: 'one' },
  };
  await store.write('calls', 'acquire', {
    ...application,
    path: 'acquire',
    status: 'failed',
  });
  await store.write('calls', 'release', {
    ...application,
    path: 'release',
    status: 'succeeded',
    output: { action: 'release', instanceId: 'other', status: 'released' },
  });
  const [result] = await incidentReceipts(
    await store.index!(),
    store,
    'test',
    ['acquire'],
    (s) => s,
  );
  assert.equal(result?.release, null);
  assert.doesNotMatch(JSON.stringify(result), /private-ref/);
});
