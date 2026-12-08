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
    revisionRef: null,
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
