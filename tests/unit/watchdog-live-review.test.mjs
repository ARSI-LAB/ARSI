import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';
import { OperationRejectedError } from '../../src/contracts/runtime/errors.ts';
import { createRuntime } from '../../src/runtime/context.js';
import { WatchdogDispatch } from '../../src/runtime/watchdog/live.ts';

const pipelineTimeout = 240_000;

async function setup(t, scenario, budget = {}) {
  const root = await mkdtemp(join(tmpdir(), 'arsi-watchdog-live-review-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtime = await createRuntime({
    rootDirectory: root,
    homeDirectory: false,
    pluginDirectories: [
      resolve('tests/fixtures/watchdog'),
      resolve('tests/fixtures/watchdog-live-review'),
    ],
  });
  t.after(() => runtime.dispose());
  const path = join(root, 'recipe.yaml');
  await writeFile(
    path,
    JSON.stringify({
      schemaVersion: 'rsi.recipe/v1',
      id: 'wd',
      watchdog: { mode: 'repair', promptFile: 'watchdog.md' },
      application: { plugin: 'test.watchdog-app' },
      policy: { id: 'policy.watchdog-live' },
      memory: false,
      reflection: false,
      bindings: {
        step: {
          plugin:
            scenario === 'listener'
              ? 'test.listener-step'
              : 'test.watchdog-budget-step',
          config: { scenario },
        },
        agent: { plugin: 'test.watchdog-budget-agent' },
      },
      budget,
    }),
  );
  await writeFile(join(root, 'watchdog.md'), 'Allow five minutes.');
  return { runtime, path, root };
}

for (const decision of ['continue', 'retry']) {
  test(
    'Listener calls drain before diagnosis and queued calls respect ' +
      decision,
    { timeout: pipelineTimeout },
    async (t) => {
      const { runtime, path } = await setup(t, 'listener');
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
        if (decision === 'retry') throw Error('Watchdog retry');
      });
      const run = runtime.manager.runAttempt(path, {
        id: 'wd',
        signal: t.signal,
        watchdogAttempt: {
          dispatch,
          async prepare() {
            return { resume: false };
          },
          business() {},
          terminal() {},
        },
      });
      if (decision === 'retry') await assert.rejects(run, /Watchdog retry/);
      else assert.equal((await run).status, 'succeeded');
      assert.equal(inspections, 1);
      assert.equal(entered.includes('late'), decision === 'continue');
      assert.equal(entered.includes('next'), decision === 'continue');
    },
  );
}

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
        evolutionId: 'rejected',
        kind: 'reflection',
        stepPath: 'steps/first',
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
      assert.equal(incidents[0].evolutions[0].evolutionId, 'rejected');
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
    const { runtime, path } = await setup(t, 'operations', { operations: 4 });
    await assert.rejects(
      runtime.manager.run(path, { id: 'wd', signal: t.signal }),
      /Budget exhausted/,
    );
    const { incidents } = await runtime.manager.facts.read('watchdog', 'wd');
    assert.equal(incidents.length, 1);
    const [incident] = incidents;
    assert.equal(incident.canContinue, false);
    assert.equal(incident.stopReason, 'budget-exhausted');
    assert.equal(incident.budgetMetric, 'operations');
    assert.match(incident.detail, /Budget exceeded: operations/);
    assert.equal(incident.calls.length, 1);
    const receipt = await runtime.manager.facts.read(
      'calls',
      incident.calls[0].callId,
    );
    assert.equal(receipt.input.name, 'optional');
    assert.equal(receipt.status, 'failed');
  },
);

test(
  'An expired wall budget interrupts live diagnosis, then a terminal repair resumes the checkpoint',
  { timeout: pipelineTimeout },
  async (t) => {
    const elapsedWallMs = 30_000;
    const { runtime, path, root } = await setup(t, 'wall', { elapsedWallMs });
    assert.equal(
      (await runtime.manager.run(path, { id: 'wd', signal: t.signal })).status,
      'succeeded',
    );
    const { incidents } = await runtime.manager.facts.read('watchdog', 'wd');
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
    const calls = await runtime.manager.facts.list('calls');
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
    const { runtime, root, path } = await setup(t, 'cancel');
    const cancelDuringDiagnosis = async () => {
      while (
        !(await access(join(root, 'live-diagnosis-started')).then(
          () => true,
          (error) => {
            if (error.code === 'ENOENT') return false;
            throw error;
          },
        ))
      )
        await delay(50, undefined, { signal: t.signal });
      await runtime.manager.cancel('wd');
    };
    await Promise.all([
      assert.rejects(
        runtime.manager.run(path, { id: 'wd', signal: t.signal }),
        /cancelled/i,
      ),
      cancelDuringDiagnosis(),
    ]);
    const { incidents } = await runtime.manager.facts.read('watchdog', 'wd');
    assert.deepEqual(
      incidents.map((i) => i.outcome),
      ['cancelled'],
    );
  },
);
