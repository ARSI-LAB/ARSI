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
import { WatchdogDispatch } from '../../src/runtime/watchdog/live.js';
import { evaluatorProgress } from '../../src/plugins/shared/evaluator-adapter/sdk.js';
import { watchdogFixture } from '../helpers/watchdog-fixture.mjs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Watchdog } from '../../web/features/experiments/watchdog.tsx';

test('SDK task evidence drains at a safe boundary without treating scores as incidents', async (t) => {
  const reports = [];
  const dispatch = new WatchdogDispatch(async (evidence) => {
    reports.push(evidence);
  });
  const run = async (statuses) =>
    dispatch.run(async () => {
      const progress = evaluatorProgress({
        experimentId: 'a',
        bindingId: 'eval',
        callId: 'c',
      });
      for (const status of statuses) {
        const event = {
          phase: 'unit',
          unitId: status,
          attemptId: '1',
          message: 'Finished: ' + status + '; score=0; progress 1/2',
        };
        progress(event);
        progress(event);
      }
    }, t.signal);
  await run(['completed', 'timeout (agent)', 'cancelled']);
  await dispatch.check(t.signal);
  assert.equal(reports.length, 0);
  await run(['invalid', 'timeout (infrastructure)']);
  assert.equal(reports.length, 0);
  await dispatch.check(t.signal);
  assert.equal(reports[0].trigger, 'task-failed');
  assert.deepEqual(
    reports[0].taskFailures.map((t) => t.status),
    ['invalid', 'timeout (infrastructure)'],
  );
  await run(['unsupported']);
  await dispatch.failed('archive failed', t.signal);
  assert.equal(reports[1].taskFailures[0].unitId, 'unsupported');
  assert.match(reports[1].detail, /archive failed/);
});

for (const scenario of ['task-only', 'task-retry']) {
  test('Watchdog retry checks actual call replay: ' + scenario, async (t) => {
    const { root, manager, run } = await watchdogFixture(t, {
      live: true,
      watchdog: { mode: 'dangerous' },
      step: {
        plugin: 'test.watchdog-step',
        config: { scenario, decision: 'retry' },
      },
    });
    const committed = scenario === 'task-only';
    if (committed)
      await assert.rejects(run(), /Cannot retry a committed task result/);
    else assert.equal((await run()).status, 'succeeded');
    const diagnostic = JSON.parse(
      await readFile(join(root, 'diagnostic-worker.json'), 'utf8'),
    );
    assert.equal(
      diagnostic.sandbox,
      committed ? 'read-only' : 'danger-full-access',
    );
    if (!committed) {
      assert.equal(await readFile(join(root, 'recovered'), 'utf8'), 'ready');
      const calls = await manager.facts.list('calls');
      const next = calls.find((call) => call.input.name === 'next');
      assert.ok(next.output.pid);
      assert.notEqual(next.output.pid, diagnostic.pid);
    }
    const { incidents } = await manager.facts.read('watchdog', 'wd');
    assert.equal(incidents.length, 1);
    const [incident] = incidents;
    assert.equal(incident.decision, 'retry');
    assert.deepEqual(incident.evidence, ['business.log']);
    assert.equal(incident.taskFailures[0].unitId, 'unit-a');
    assert.equal(diagnostic.receipts.length, 1);
    assert.equal(
      diagnostic.receipts[0].callId,
      incident.taskFailures[0].callId,
    );
    assert.equal(
      diagnostic.receipts[0].status,
      committed ? 'succeeded' : 'failed',
    );
    assert.deepEqual(
      incident.interruptedCalls,
      committed ? [] : [incident.taskFailures[0].callId],
    );
    assert.equal(
      incident.replayProgress,
      committed ? undefined : 'previous calls succeeded',
    );
    assert.equal(
      (await readFile(join(root, 'business.log'), 'utf8'))
        .split('\n')
        .filter((line) => line === 'evaluate').length,
      committed ? 1 : 2,
    );
  });
}

test('Dangerous Watchdog inspects a committed result without repairs or replay', async (t) => {
  const { root, manager, run } = await watchdogFixture(t, {
    live: true,
    watchdog: { mode: 'dangerous' },
    step: {
      plugin: 'test.watchdog-step',
      config: { scenario: 'task-only', decision: 'continue' },
    },
  });
  assert.equal((await run()).status, 'succeeded');
  const {
    incidents: [incident],
  } = await manager.facts.read('watchdog', 'wd');
  assert.equal(incident.decision, 'continue');
  assert.equal(incident.outcome, 'continued');
  assert.deepEqual(incident.actions, []);
  assert.equal(incident.candidateSettings, undefined);
  await assert.rejects(readFile(join(root, 'recovered')), { code: 'ENOENT' });
  assert.equal(
    (await readFile(join(root, 'business.log'), 'utf8'))
      .split('\n')
      .filter((line) => line === 'evaluate').length,
    1,
  );
});

test('Watchdog distinguishes continued task incidents from terminal failures', () => {
  const render = (trigger, outcome) =>
    renderToStaticMarkup(
      React.createElement(Watchdog, {
        data: {
          id: 'demo',
          watchdog: [
            {
              id: 'i',
              mode: 'basic',
              at: '2026-01-01T00:00:00Z',
              trigger,
              outcome,
              detail: 'unit-a: invalid',
              changedFields: [],
              actions: [],
              evidence: [],
            },
          ],
        },
      }),
    );
  const html = render('task-failed', 'continued');
  assert.match(html, /Evaluator task failed/);
  assert.match(html, /Continued in the same worker/);
  assert.match(html, /unit-a: invalid/);
  assert.doesNotMatch(html, /Experiment failed/);
  assert.match(render('experiment-failed', 'failed'), /Experiment failed/);
});
