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
