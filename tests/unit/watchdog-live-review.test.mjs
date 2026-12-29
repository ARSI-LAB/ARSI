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
import { access, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { OperationRejectedError } from '../../src/contracts/runtime/errors.ts';
import { watchdogFixture } from '../helpers/watchdog-fixture.mjs';
import { workerAttempt } from '../../src/runtime/manager/index.ts';
import { registerWorkerWatchdog } from '../../src/runtime/builtins.ts';
import { diagnose } from '../../src/runtime/watchdog/recovery.ts';
import { WatchdogDispatch } from '../../src/runtime/watchdog/live.ts';

const pipelineTimeout = 240_000;

async function budgetFixture(t, scenario, budget = {}) {
  const f = await watchdogFixture(t, {
    live: true,
    extensions: ['watchdog-live-review'],
    step: { plugin: 'test.watchdog-step', config: { scenario } },
    agent: { plugin: 'test.watchdog-budget-agent' },
    watchdog: { mode: 'repair', promptFile: 'watchdog.md' },
    budget,
  });
  await writeFile(join(f.root, 'watchdog.md'), 'Allow five minutes.');
  return f;
}

for (const [release, measured, decision] of [
  ['succeeded', false, 'blocked'],
  [null, true, 'blocked'],
  ['unknown', true, 'blocked'],
  ['failed', true, 'blocked'],
  ['succeeded', true, 'retry'],
])
  test(`automatic retry requires confirmed release (${release}) and readable measurement (${measured})`, async (t) => {
    const { root, path, manager, recipe } = await budgetFixture(t, 'handled', {
      elapsedWallMs: 30_000,
    });
    await registerWorkerWatchdog(manager.options.registry);
    await writeFile(join(root, 'environment.json'), '{}');
    const store = manager.records('wd');
    await store.write('calls', 'evaluate', {
      bindingId: 'evaluator',
      status: 'succeeded',
      output: { measurementRef: 'm1' },
    });
    if (measured)
      await store.write('measurements', 'm1', {
        ref: 'm1',
        experimentId: 'wd',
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
    if (release)
      await store.write('calls', 'release', {
        ...application,
        path: 'release',
        status: release,
      });
    const result = await diagnose(
      manager,
      {
        id: 'wd',
        recipePath: path,
        settings: root,
        config: recipe.watchdog,
        instructions: 'Allow five minutes.',
        incident: {
          id: 'incomplete',
          trigger: 'experiment-failed',
          budgetMetric: 'elapsedWallMs',
          interruptedCalls: ['acquire'],
        },
      },
      t.signal,
    );
    assert.equal(result.decision, decision);
    if (decision === 'blocked') {
      assert.match(result.reason, /Incomplete incident receipts/);
      assert.equal(result.candidateSettings, undefined);
    } else assert.equal(typeof result.candidateSettings, 'string');
  });

test(
  'Listener calls drain before diagnosis and queued calls stay paused on retry',
  { timeout: pipelineTimeout },
  async (t) => {
    const { runtime, path, recipe } = await watchdogFixture(t, {
      live: true,
      step: { plugin: 'test.listener-step' },
    });
    const slowStarted = Promise.withResolvers();
    const lateRequested = Promise.withResolvers();
    const entered = [];
    runtime.registry.registerOperation({
      id: 'test.listener-step',
      contract: runtime.registry.get('test.watchdog-step').contract,
      configSchema: { type: 'object' },
      async create(_config, instance) {
        instance.event.on(
          'rsi/policy-step-completed',
          async ({ stepPath }, ctx) => {
            if (stepPath === 'steps/first')
              await ctx.invoke('step', { name: 'slow' });
            if (stepPath === 'steps/second') {
              lateRequested.resolve();
              await ctx.invoke('step', { name: 'late' });
            }
          },
        );
        instance.event.on('rsi/call-failed', async (_event, ctx) => {
          // This listener is awaited by the admitted parent.
          await ctx.invoke('step', { name: 'failure-handler' });
        });
        return {
          async execute({ name }, ctx) {
            entered.push(name);
            if (name === 'optional')
              throw new OperationRejectedError('Optional result unavailable');
            if (name === 'slow') {
              slowStarted.resolve();
              await lateRequested.promise;
              await ctx.invoke('step', { name: 'child-of-slow' });
            }
            if (name === 'evaluate') {
              await slowStarted.promise;
              await assert.rejects(
                ctx.invoke('step', { name: 'optional' }),
                OperationRejectedError,
              );
            }
            return { name };
          },
          async dispose() {},
        };
      },
    });
    let inspections = 0;
    const dispatch = new WatchdogDispatch(async (incident, canContinue) => {
      inspections++;
      assert.equal(canContinue, true);
      assert.equal(incident.calls.length, 1);
      const receipts = await runtime.manager.facts.list('calls');
      for (const name of ['slow', 'child-of-slow', 'failure-handler'])
        assert.equal(
          receipts.find((r) => r.input.name === name)?.status,
          'succeeded',
          name,
        );
      assert.equal(entered.includes('late'), false);
      assert.equal(entered.includes('next'), false);
      throw Error('Watchdog retry');
    });
    const run = runtime.manager.run(path, {
      id: 'wd',
      signal: t.signal,
      [workerAttempt]: {
        dispatch,
        async prepare() {
          return recipe;
        },
        business() {},
        terminal() {},
      },
    });
    await assert.rejects(run, /Watchdog retry/);
    assert.equal(inspections, 1);
    assert.equal(entered.includes('late'), false);
    assert.equal(entered.includes('next'), false);
  },
);

test(
  'Aborting admission leaves terminal evidence available with a hung branch',
  { timeout: 3000 },
  async () => {
    const business = new AbortController();
    const supervisor = new AbortController();
    const hung = Promise.withResolvers();
    const incidents = [];
    const dispatch = new WatchdogDispatch(async (incident, canContinue) => {
      assert.equal(canContinue, false);
      incidents.push(incident);
    });
    const running = dispatch.run(() => hung.promise, business.signal);
    try {
      dispatch.observe({
        experimentId: 'wd',
        callId: 'failed-call',
        parentCallId: 'root',
        bindingId: 'step',
        bindingRef: 'binding',
        revisionRef: null,
        path: 'steps/first',
        status: 'failed',
      });
      const queued = dispatch.run(
        () => assert.fail('Unexpected admission'),
        business.signal,
      );
      await setImmediate();
      const reason = Error('Deadline reached');
      business.abort(reason);
      await assert.rejects(queued, (error) => error === reason);
      await dispatch.failed(reason.message, supervisor.signal, 'elapsedWallMs');
      assert.equal(incidents.length, 1);
      assert.match(incidents[0].detail, /Deadline reached/);
      assert.equal(incidents[0].trigger, 'experiment-failed');
      assert.deepEqual(incidents[0].interruptedCalls, ['failed-call']);
    } finally {
      hung.resolve();
      await running;
    }
  },
);

test(
  'Terminal budget diagnosis includes the handled rejection and the failed operations charge',
  { timeout: pipelineTimeout },
  async (t) => {
    const { manager, run } = await budgetFixture(t, 'operations', {
      operations: 4,
    });
    await assert.rejects(run(), /Budget exhausted/);
    const { incidents } = await manager.facts.read('watchdog', 'wd');
    assert.equal(incidents.length, 1);
    const [incident] = incidents;
    assert.equal(incident.canContinue, false);
    assert.equal(incident.decision, 'blocked');
    assert.equal(incident.outcome, 'blocked');
    assert.equal(incident.stopReason, 'budget-exhausted');
    assert.equal(incident.budgetMetric, 'operations');
    assert.match(incident.detail, /Budget exceeded: operations/);
    assert.equal(incident.calls.length, 1);
    const receipt = await manager.facts.read('calls', incident.calls[0].callId);
    const receipts = JSON.parse(
      await readFile(
        join(manager.rootDirectory, 'diagnostic-receipts.json'),
        'utf8',
      ),
    );
    const child = receipts.find((item) => item.callId === receipt.callId);
    assert.match(child.errorPreview, /Optional result unavailable/);
    assert.equal(child.parent.callId, receipt.parentCallId);
    assert.equal('input' in child, false);
    assert.equal(receipt.input.name, 'optional');
    assert.equal(receipt.status, 'failed');
  },
);

test(
  'An expired wall budget interrupts live diagnosis, then a terminal repair resumes the checkpoint',
  { timeout: pipelineTimeout },
  async (t) => {
    const elapsedWallMs = 30_000;
    const { manager, run, path, root } = await budgetFixture(t, 'handled', {
      elapsedWallMs,
    });
    assert.equal((await run()).status, 'succeeded');
    const { incidents } = await manager.facts.read('watchdog', 'wd');
    assert.equal(incidents.length, 2);
    const [live, terminal] = incidents;
    const started = JSON.parse(
      await readFile(join(root, 'live-diagnosis-started'), 'utf8'),
    );
    assert.equal(started.incidentId, live.id);
    assert.equal(live.canContinue, true);
    assert.equal(live.outcome, 'interrupted');
    assert.equal(live.budgetMetric, 'elapsedWallMs');
    assert.ok(live.finishedAt <= terminal.at);
    assert.equal(terminal.canContinue, false);
    assert.equal(terminal.stopReason, 'budget-exhausted');
    assert.equal(terminal.budgetMetric, 'elapsedWallMs');
    assert.equal(terminal.decision, 'retry');
    assert.equal(terminal.outcome, 'succeeded');
    assert.deepEqual(terminal.changedFields, ['recipe.budget.elapsedWallMs']);
    const calls = await manager.facts.list('calls');
    assert.equal(
      calls.find((call) => call.input.name === 'evaluate')?.output.pid,
      started.pid,
    );
    const next = calls.find((call) => call.input.name === 'next');
    assert.equal(next.status, 'succeeded');
    assert.notEqual(next.output.pid, started.pid);
    assert.equal(
      JSON.parse(await readFile(path, 'utf8')).budget.elapsedWallMs,
      elapsedWallMs,
    );
  },
);

test(
  'Operator cancellation during live diagnosis stops recovery',
  { timeout: pipelineTimeout },
  async (t) => {
    const { manager, run, root } = await budgetFixture(t, 'handled');
    const started = join(root, 'live-diagnosis-started');
    await Promise.all([
      assert.rejects(run(), /cancelled/i),
      t
        .waitFor(() => access(started), { timeout: pipelineTimeout })
        .then(() => manager.cancel('wd')),
    ]);
    const { incidents } = await manager.facts.read('watchdog', 'wd');
    assert.deepEqual(
      incidents.map((i) => i.outcome),
      ['cancelled'],
    );
  },
);
