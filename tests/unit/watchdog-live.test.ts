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

import { evolutionObserver } from '../../src/runtime/evolution/health.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { once } from 'node:events';
import { WatchdogDispatch } from '../../src/runtime/watchdog/live.js';

test('parallel admission waits for the parent fallback, sibling checkpoint and one decision', async () => {
  const log: string[] = [];
  const finishSibling = new AbortController();
  const answer = new AbortController();
  const started = new AbortController();
  const diagnosing = once(started.signal, 'abort');
  const signal = new AbortController().signal;
  const dispatch = new WatchdogDispatch(async (incident, canContinue) => {
    assert.equal(canContinue, true);
    assert.deepEqual(incident.interruptedCalls, ['child', 'parent']);
    log.push('diagnosing');
    started.abort();
    await once(answer.signal, 'abort');
  });
  const event = {
    status: 'failed' as const,
    callId: 'child',
    bindingId: 'step',
    parentCallId: 'parent',
    experimentId: 'test',
    path: 'steps/grade',
    bindingRef: 'binding',
    policyRevisionRef: null,
  };
  const sibling = dispatch.run(async () => {
    await once(finishSibling.signal, 'abort');
    log.push('sibling checkpoint');
  }, signal);
  await dispatch.run(async () => {
    dispatch.observe(event);
    dispatch.observe(event);
    dispatch.observe({ ...event, callId: 'parent', parentCallId: 'root' });
    log.push('fallback checkpoint');
  }, signal);
  const queued = [1, 2].map((n) =>
    dispatch.run(async () => {
      log.push('next ' + n);
    }, signal),
  );
  await setImmediate();
  assert.deepEqual(log, ['fallback checkpoint']);
  finishSibling.abort();
  await diagnosing;
  assert.deepEqual(log, [
    'fallback checkpoint',
    'sibling checkpoint',
    'diagnosing',
  ]);
  answer.abort();
  await Promise.all([sibling, ...queued]);
  assert.deepEqual(log.slice(3).sort(), ['next 1', 'next 2']);
});

test('Watchdog checks consecutive module failures across unrelated cycles and resets after success', async () => {
  const signals: string[] = [];
  const signal = new AbortController().signal;
  const dispatch = new WatchdogDispatch(async (incident) => {
    signals.push(String(incident.trigger));
    assert.deepEqual(incident.interruptedCalls, []);
  });
  let n = 0;
  const cycle = async (kind: 'memory' | 'reflection', failed: boolean) => {
    await dispatch.run(
      async () =>
        evolutionObserver.getStore()?.({
          kind,
          failed,
          evolutionId: 'run-' + ++n,
        }),
      signal,
    );
    await dispatch.check(signal);
  };
  await cycle('memory', true);
  await cycle('memory', false);
  await cycle('reflection', true);
  await cycle('memory', true);
  assert.equal(signals.length, 0);
  await cycle('reflection', true);
  await cycle('memory', true);
  assert.deepEqual(signals, ['evolution-failed', 'evolution-failed']);
});
