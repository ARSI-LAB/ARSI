import assert from 'node:assert/strict';
import test from 'node:test';
import { WatchdogDispatch } from '../../src/runtime/watchdog/live.js';
import { evaluatorProgress } from '../../src/plugins/shared/evaluator-adapter/sdk.js';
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
