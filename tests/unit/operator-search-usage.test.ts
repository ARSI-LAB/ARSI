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
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { JsonObject } from '../../src/contracts/index.js';
import { ExperimentStore } from '../../src/runtime/storage/experiments.js';

async function workspace(t: TestContext) {
  const cwd = await mkdtemp(join(tmpdir(), 'operator usage-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const facts = new ExperimentStore(join(cwd, '.rsi'));
  const run = (...args: string[]) =>
    spawnSync(
      process.execPath,
      [
        '--import',
        import.meta.resolve('tsx'),
        fileURLToPath(
          new URL(
            '../../src/entries/operator-search-usage.ts',
            import.meta.url,
          ),
        ),
        ...args,
      ],
      { cwd, encoding: 'utf8', timeout: 30000 },
    );
  function report(id: string) {
    const result = run(id);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  return { facts, run, report };
}

test('operator usage separates candidate work from supporting Agent calls', async (t) => {
  const experiment = {
    id: 'operator-run',
    status: 'succeeded',
    output: { metricsRounds: [{ round: 1 }] },
  };
  const startedAt = '2026-12-01T01:00:00.000Z';
  const finishedAt = '2026-12-01T01:00:00.100Z';
  const call = (
    callId: string,
    contractId: string,
    options: JsonObject = {},
  ) => ({
    experimentId: experiment.id,
    callId,
    contractId,
    parentCallId: 'root',
    status: 'succeeded',
    startedAt,
    finishedAt,
    ...options,
  });
  const agent = (
    id: string,
    parentCallId: string,
    input: JsonObject,
    sessionId: string,
  ) =>
    call(id, 'contract.agent', { parentCallId, input, output: { sessionId } });
  const receipts = [
    agent('diagnose', 'p1', { tools: [{ name: 'submit_diagnosis' }] }, 'diag'),
    call('p1', 'contract.proposer-operator', {
      path: 'steps/metrics_loop/iteration-0/metrics_propose',
      input: { action: 'propose' },
      output: { status: 'created', candidateRef: 'c1' },
    }),
    agent('generate', 'p1', { capture: ['candidate'] }, 'generation'),
    call('p2', 'contract.proposer-operator', {
      input: { action: 'propose' },
      output: { status: 'no-change', candidateRef: 'c1' },
    }),
    call('fix', 'contract.proposer-operator', {
      input: { action: 'repair' },
      output: { status: 'created', candidateRef: 'c2' },
    }),
    agent('repair', 'fix', { capture: ['candidate'] }, 'generation'),
    call('s', 'contract.summarizer-operator', {
      path: 'steps/metrics_loop/iteration-0/metrics_summarize',
      startedAt: '2026-12-01T03:00:00.000Z',
      finishedAt: '2026-12-01T03:00:00.250Z',
    }),
    agent('summarize', 's', {}, 'summary'),
    call('m', 'contract.memory'),
    agent('memory', 'm', {}, 'memory'),
    call('r', 'contract.reflection'),
    agent('reflection', 'r', {}, 'reflection'),
    call('profile', 'contract.operatorbench', { input: { action: 'profile' } }),
    call('evaluate', 'contract.operatorbench', {
      input: { action: 'evaluate' },
    }),
    agent('reused-session', 'p1', { capture: ['candidate'] }, 'generation'),
    call('failed-diagnosis', 'contract.agent', {
      parentCallId: 'p2',
      input: { tools: [{ name: 'submit_diagnosis' }] },
      status: 'failed',
    }),
    call('foreign', 'contract.proposer-operator', {
      experimentId: 'foreign',
      input: { action: 'propose' },
      output: { status: 'created', candidateRef: 'foreign' },
    }),
  ];
  const { facts, report } = await workspace(t);
  await facts.write('experiments', experiment.id, experiment);
  for (const receipt of receipts)
    await facts.write('calls', receipt.callId, receipt);
  assert.deepEqual(report(experiment.id), {
    id: experiment.id,
    operatorSearchUsage: {
      proposals: { calls: 2, candidatesCreated: 1 },
      repairs: { calls: 1, candidatesCreated: 1 },
      profiles: { calls: 1, elapsedMs: 100 },
      metricsRounds: [
        {
          round: 1,
          committed: true,
          calls: 2,
          timedCalls: 2,
          callElapsedMs: 350,
        },
      ],
      agentCalls: {
        propose: {
          calls: 2,
          recordedSessions: 1,
          callsWithoutSessionId: 0,
          elapsedMs: 200,
        },
        repair: {
          calls: 1,
          recordedSessions: 1,
          callsWithoutSessionId: 0,
          elapsedMs: 100,
        },
        diagnosis: {
          calls: 2,
          recordedSessions: 1,
          callsWithoutSessionId: 1,
          elapsedMs: 200,
        },
        summary: {
          calls: 1,
          recordedSessions: 1,
          callsWithoutSessionId: 0,
          elapsedMs: 100,
        },
        memory: {
          calls: 1,
          recordedSessions: 1,
          callsWithoutSessionId: 0,
          elapsedMs: 100,
        },
        reflection: {
          calls: 1,
          recordedSessions: 1,
          callsWithoutSessionId: 0,
          elapsedMs: 100,
        },
      },
    },
  });
});

test('operator usage identifies checkpointed rounds and untimed calls in an interrupted search', async (t) => {
  const experiment = { id: 'interrupted', status: 'cancelled' };
  const first = 'steps/metrics_loop/iteration-0';
  const second = 'steps/metrics_loop/iteration-1';
  const checkpoint = {
    schemaVersion: 'rsi.policy-checkpoint/v1',
    identity: 'fixture',
    journal: {
      [first + '/append_metric_round']: {
        result: { kind: 'completed', output: null },
        patch: { metricsRounds: [{ round: 1 }] },
      },
    },
    boundaries: {},
  };
  const calls: JsonObject[] = [
    {
      experimentId: experiment.id,
      callId: 'saved',
      parentCallId: 'root',
      path: first + '/metrics_propose',
      startedAt: '2026-12-01T01:00:00.000Z',
      finishedAt: '2026-12-01T01:00:00.100Z',
    },
    {
      experimentId: experiment.id,
      callId: 'pending',
      parentCallId: 'root',
      path: second + '/metrics_propose',
      startedAt: '2026-12-01T02:00:00.000Z',
    },
  ];
  const { facts, report } = await workspace(t);
  await facts.write('experiments', experiment.id, experiment);
  await facts.write('checkpoints', experiment.id, checkpoint);
  for (const [i, call] of calls.entries())
    await facts.write('calls', String(i), call);
  assert.deepEqual(report(experiment.id).operatorSearchUsage.metricsRounds, [
    {
      round: 1,
      committed: true,
      calls: 1,
      timedCalls: 1,
      callElapsedMs: 100,
    },
    {
      round: 2,
      committed: false,
      calls: 1,
      timedCalls: 0,
      callElapsedMs: null,
    },
  ]);
});

test('operator usage groups TS calls by reported metrics round across reordered Sessions and retries', async (t) => {
  const { facts, report } = await workspace(t);
  const experimentId = 'reordered';
  await facts.write('experiments', experimentId, {
    id: experimentId,
    status: 'cancelled',
  });
  await facts.write('checkpoints', experimentId, {
    schemaVersion: 'rsi.strategy-head/v1',
    active: { state: { metricsRounds: [{ round: 3 }] } },
  });
  for (const id of ['a', 'b', 'z']) {
    await facts.write('strategy-attempts', 'attempt-' + id, {
      experimentId,
      id,
      name: 'metrics',
    });
  }
  const write = (callId: string, sessionId: string, input: JsonObject) =>
    facts.write('calls', callId, {
      experimentId,
      callId,
      sessionId,
      parentCallId: 'root',
      input,
      startedAt: '2026-12-01T01:00:00.000Z',
      finishedAt: '2026-12-01T01:00:00.100Z',
    });
  await write('evaluation', 'z', { action: 'evaluate' });
  await write('summary', 'b', {
    action: 'summarize',
    phase: 'metrics',
    round: 3,
  });
  await write('proposal', 'z', {
    action: 'propose',
    phase: 'metrics',
    round: 3,
  });
  await write('pending', 'a', {
    action: 'propose',
    phase: 'metrics',
    round: 4,
  });
  await write('unrelated', 'default', { action: 'evaluate' });
  assert.deepEqual(report(experimentId).operatorSearchUsage.metricsRounds, [
    { round: 3, committed: true, calls: 3, timedCalls: 3, callElapsedMs: 300 },
    { round: 4, committed: false, calls: 1, timedCalls: 1, callElapsedMs: 100 },
  ]);
});

test('operator usage distinguishes a startup without calls from a missing experiment', async (t) => {
  const { facts, report, run } = await workspace(t);
  await facts.write('watchdog-startups', 'startup', { id: 'startup' });
  const { operatorSearchUsage } = report('startup');
  assert.equal(operatorSearchUsage.proposals.calls, 0);
  assert.deepEqual(operatorSearchUsage.metricsRounds, []);
  const result = run('missing');
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Experiment missing not found/);
});
