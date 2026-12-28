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
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { watchdogFixture } from '../helpers/watchdog-fixture.mjs';

function step(scenario, decision) {
  return { plugin: 'test.watchdog-step', config: { scenario, decision } };
}

async function onlyIncident(manager) {
  const { incidents } = await manager.facts.read('watchdog', 'wd');
  assert.equal(incidents.length, 1);
  return incidents[0];
}

test('A file-backed SDK run defaults to a supervised worker without invoking diagnosis', async (t) => {
  const { manager, root, run, runtime } = await watchdogFixture(t);
  runtime.registry.registerOperation({
    ...runtime.registry.get('test.watchdog-step'),
    id: 'test.unused-host-step',
  });
  const record = await run();
  assert.equal(record.status, 'succeeded');
  assert.deepEqual(record.recipe.watchdog, { mode: 'basic' });
  assert.ok(Number.isInteger(record.output.pid));
  assert.notEqual(record.output.pid, process.pid);
  assert.deepEqual(await manager.facts.list('watchdog'), []);
  await assert.rejects(readFile(join(root, 'diagnosis.log')), {
    code: 'ENOENT',
  });
});

test('An explicit false disables supervision for a failing file-backed Recipe', async (t) => {
  const { manager, root, run, runtime } = await watchdogFixture(t, {
    watchdog: false,
    step: step('retry'),
  });
  await assert.rejects(run(), /Transient worker failure/);
  assert.equal(runtime.registry.context.get('rsiWatchdog'), undefined);
  assert.equal((await manager.get('wd')).recipe.watchdog, false);
  const calls = await manager.facts.list('calls');
  assert.equal(
    calls.find((call) => call.input.name === 'prepare')?.output.pid,
    process.pid,
  );
  assert.deepEqual(await manager.facts.list('watchdog-startups'), []);
  assert.deepEqual(await manager.facts.list('watchdog'), []);
  assert.equal(
    await readFile(join(root, 'business.log'), 'utf8'),
    'prepare\nevaluate\n',
  );
});

test('A host-only plugin runs in the SDK process with Watchdog disabled', async (t) => {
  const { runtime, run } = await watchdogFixture(t, {
    watchdog: false,
    step: { plugin: 'test.host-step' },
  });
  runtime.registry.registerOperation({
    ...runtime.registry.get('test.watchdog-step'),
    id: 'test.host-step',
  });
  const record = await run();
  assert.equal(record.status, 'succeeded');
  assert.equal(record.output.pid, process.pid);
});

test('Continue releases the next step in the same worker after a handled call fails', async (t) => {
  const { manager, run, root } = await watchdogFixture(t, {
    live: true,
    step: step('handled', 'continue'),
  });
  assert.equal((await run()).status, 'succeeded');
  const incident = await onlyIncident(manager);
  assert.equal(incident.trigger, 'call-failed');
  assert.equal(incident.canContinue, true);
  assert.equal(incident.outcome, 'continued');
  assert.equal(
    await readFile(join(root, 'codex-sandbox.json'), 'utf8'),
    'false',
  );
  const calls = await manager.facts.list('calls');
  const next = calls.find((call) => call.input.name === 'next');
  const evaluate = calls.find((call) => call.input.name === 'evaluate');
  assert.ok(evaluate.output.pid);
  assert.equal(next.output.pid, evaluate.output.pid);
  assert.equal(
    await readFile(join(root, 'business.log'), 'utf8'),
    'prepare\nevaluate\noptional\nnext\n',
  );
});

test('A short business Agent deadline leaves time for Watchdog diagnosis', async (t) => {
  const { manager, run, recipe, path } = await watchdogFixture(t, {
    step: step('retry', 'retry'),
  });
  recipe.bindings.agent.config.timeoutMs = 1;
  await writeFile(path, JSON.stringify(recipe));
  const result = await run();
  assert.equal(result.status, 'succeeded');
  assert.equal(result.recipe.bindings.agent.config.timeoutMs, 1);
  assert.equal((await onlyIncident(manager)).outcome, 'succeeded');
});

test('Repair preserves native permissions and overrides only the diagnostic deadline', async (t) => {
  const { manager, run, root, recipe, path } = await watchdogFixture(t, {
    step: step('retry', 'retry'),
    watchdog: { mode: 'repair', timeoutMs: 60_000 },
  });
  recipe.bindings.agent.config.timeoutMs = 1;
  await writeFile(path, JSON.stringify(recipe));
  const result = await run();
  assert.equal(result.status, 'succeeded');
  assert.equal(
    await readFile(join(root, 'codex-sandbox.json'), 'utf8'),
    'false',
  );
  assert.equal(result.recipe.bindings.agent.config.timeoutMs, 1);
  assert.equal(result.recipe.bindings.step.config.timeout, 100);
  assert.equal((await onlyIncident(manager)).outcome, 'succeeded');
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), recipe);
});

test('An explicit diagnosis deadline stops a stalled Agent without replay', async (t) => {
  const { manager, run, root } = await watchdogFixture(t, {
    step: step('retry', 'stall'),
    watchdog: { mode: 'basic', timeoutMs: 5_000 },
  });
  const timeout =
    /Watchdog diagnosis timed out after 5000 ms \(agent\.codex\).*watchdog\.timeoutMs/;
  await assert.rejects(run(), timeout);
  const incident = await onlyIncident(manager);
  assert.equal(incident.outcome, 'blocked');
  assert.match(incident.error, timeout);
  assert.match(incident.error, /No activity recorded after task submission/);
  assert.equal(
    await readFile(join(root, 'business.log'), 'utf8'),
    'prepare\nevaluate\n',
  );
});

test('Repair edits require a restart even when a handled failure could continue', async (t) => {
  const { manager, run, path, recipe, root } = await watchdogFixture(t, {
    live: true,
    step: step('handled', 'continue'),
    watchdog: { mode: 'repair' },
  });
  await assert.rejects(run(), /restart to apply changed settings/);
  assert.equal((await onlyIncident(manager)).outcome, 'blocked');
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), recipe);
  assert.equal(
    await readFile(join(root, 'business.log'), 'utf8'),
    'prepare\nevaluate\noptional\n',
  );
});

test('A blocked decision stops the next business step after a handled failure', async (t) => {
  const { manager, run, root } = await watchdogFixture(t, {
    live: true,
    step: step('handled', 'blocked'),
  });
  await assert.rejects(run(), /Watchdog blocked/);
  const incident = await onlyIncident(manager);
  assert.equal(incident.canContinue, true);
  assert.equal(incident.decision, 'blocked');
  assert.equal(incident.outcome, 'blocked');
  assert.equal(
    await readFile(join(root, 'business.log'), 'utf8'),
    'prepare\nevaluate\noptional\n',
  );
});

test('An unknown terminal call cannot continue', async (t) => {
  const { manager, run } = await watchdogFixture(t, {
    step: step('unknown', 'continue'),
  });
  await assert.rejects(run(), /cannot continue a failed experiment/);
  const incident = await onlyIncident(manager);
  assert.equal(incident.trigger, 'call-unknown');
  assert.equal(incident.canContinue, false);
  assert.equal(incident.outcome, 'blocked');
});

test('A crash during a call restarts from the checkpoint and confirms the interrupted receipt', async (t) => {
  const { manager, run, root } = await watchdogFixture(t, {
    step: step('crash'),
    memory: { configFile: './memory.yaml' },
  });
  await writeFile(
    join(root, 'memory.yaml'),
    JSON.stringify({ dreaming: false }),
  );
  assert.equal((await run()).status, 'succeeded');
  const incident = await onlyIncident(manager);
  assert.equal(incident.trigger, 'process-exit');
  assert.equal(incident.decision, 'retry');
  assert.equal(incident.outcome, 'succeeded');
  assert.deepEqual(incident.actions, []);
  assert.equal(incident.settings, undefined);
  assert.equal(incident.replayProgress, 'previous calls succeeded');
  const dir = join(manager.directory, 'experiments/wd/memory/sessions/default');
  const index = await readFile(join(dir, 'index.md'), 'utf8');
  assert.equal(index.match(/\| WatchDogMemory \|/g)?.length, 1);
  assert.match(
    index,
    /WatchDogMemory \| W1 .*retry .*succeeded .*previous calls succeeded/,
  );
  const { refs } = JSON.parse(await readFile(join(dir, 'refs.json'), 'utf8'));
  assert.deepEqual(refs.W1, { type: 'incident', incidentId: incident.id });
  assert.equal(
    await readFile(join(root, 'business.log'), 'utf8'),
    'prepare\nevaluate\nevaluate\n',
  );
});

async function memoryFixture(t, config = {}, triggerStep = 'second') {
  const fixture = await watchdogFixture(t, {
    memory: { configFile: './memory.yaml' },
  });
  await writeFile(
    join(fixture.root, 'memory.yaml'),
    JSON.stringify({
      trigger: { on: 'after-step', step: triggerStep },
      evidence: { view: 'execution' },
      implementation: { ref: 'test.watchdog-memory', config },
    }),
  );
  return fixture;
}

test('A rejected Memory proposal is persisted without invoking the Watchdog Agent', async (t) => {
  const { root, run, manager } = await memoryFixture(t);
  assert.equal((await run()).status, 'succeeded');
  const updates = await manager.facts.list('evolution-runs');
  assert.equal(updates.length, 1);
  const [update] = updates;
  assert.equal(update.status, 'rejected');
  assert.match(update.result.reason, /Missing verified Memory publication/);
  assert.equal(
    (await manager.facts.read('calls', update.callId)).status,
    'succeeded',
  );
  assert.deepEqual(await manager.facts.list('watchdog'), []);
  await assert.rejects(readFile(join(root, 'diagnosis.log')), {
    code: 'ENOENT',
  });
});

test('A single failed Memory call stays checkpointed without diagnosis', async (t) => {
  const { root, run, manager } = await memoryFixture(t, { failCall: true });
  assert.equal((await run()).status, 'succeeded');
  const updates = await manager.facts.list('evolution-runs');
  assert.equal(updates.length, 1);
  assert.equal(updates[0].status, 'rejected');
  assert.deepEqual(await manager.facts.list('watchdog'), []);
  assert.equal(
    await readFile(join(root, 'business.log'), 'utf8'),
    'prepare\nevaluate\nmemory\n',
  );
});

test('Two handled Memory call failures trigger only evolution diagnosis', async (t) => {
  const { root, run, manager } = await memoryFixture(
    t,
    { failCall: true },
    'first',
  );
  assert.equal((await run()).status, 'succeeded');
  const incident = await onlyIncident(manager);
  assert.equal(incident.trigger, 'evolution-failed');
  assert.deepEqual(incident.interruptedCalls, []);
  assert.equal(
    await readFile(join(root, 'diagnosis.log'), 'utf8'),
    'evolution-failed\n',
  );
});

test('Dangerous recovery after a crash uses a fresh worker even with unchanged settings', async (t) => {
  const { manager, run, root } = await watchdogFixture(t, {
    watchdog: { mode: 'dangerous' },
    step: step('crash', 'retry'),
  });
  const record = await run();
  assert.equal(record.status, 'succeeded');
  const diagnostic = JSON.parse(
    await readFile(join(root, 'diagnostic-worker.json'), 'utf8'),
  );
  assert.equal(diagnostic.sandbox, 'danger-full-access');
  assert.notEqual(record.output.pid, diagnostic.pid);
  assert.equal(await readFile(join(root, 'recovered'), 'utf8'), 'ready');
  const incident = await onlyIncident(manager);
  assert.equal(incident.mode, 'dangerous');
  assert.deepEqual(incident.changedFields, []);
  assert.deepEqual(incident.actions, ['Updated external file']);
  assert.equal(incident.replayProgress, 'previous calls succeeded');
});

test('Repair cannot promote its own snapshot to dangerous', async (t) => {
  const { manager, run, root } = await watchdogFixture(t, {
    watchdog: { mode: 'repair' },
    step: {
      plugin: 'test.watchdog-step',
      config: { scenario: 'retry', decision: 'retry', escalate: true },
    },
  });
  await assert.rejects(run(), /cannot change its recovery mode/);
  assert.equal((await onlyIncident(manager)).outcome, 'blocked');
  assert.equal(
    JSON.parse(await readFile(join(root, 'diagnostic-worker.json'), 'utf8'))
      .sandbox,
    undefined,
  );
});

test('Dangerous changes require retry instead of continuing a stale worker', async (t) => {
  const { manager, run } = await watchdogFixture(t, {
    watchdog: { mode: 'dangerous' },
    live: true,
    step: step('handled', 'continue'),
  });
  await assert.rejects(run(), /restart after external changes/);
  assert.equal((await onlyIncident(manager)).outcome, 'blocked');
});

for (const repeated of [false, true]) {
  test(
    'Handled Reflection child failures allow independent work and diagnose only a streak, repeated=' +
      repeated,
    async (t) => {
      const { manager, root, run } = await watchdogFixture(t, {
        ...(repeated ? { policy: { id: 'policy.watchdog-loop' } } : {}),
        reflection: { configFile: './reflection.yaml' },
      });
      await writeFile(join(root, 'goal.md'), 'Improve the trigger.');
      await writeFile(
        join(root, 'reflection.yaml'),
        JSON.stringify({
          trigger: repeated
            ? { on: 'loop', every: 1 }
            : { on: 'after-step', step: 'first', every: 1 },
          evidence: { includeBindings: ['step'] },
          targets: { triggers: ['reflection'] },
          goal: './goal.md',
          implementation: { ref: 'test.watchdog-reflection', config: {} },
        }),
      );
      assert.equal((await run()).status, 'succeeded');
      assert.equal(
        await readFile(join(root, 'business.log'), 'utf8'),
        'prepare\nreflect\n'.repeat(repeated ? 2 : 1) + 'evaluate\n',
      );
      if (!repeated) assert.deepEqual(await manager.facts.list('watchdog'), []);
      else {
        const incident = await onlyIncident(manager);
        assert.equal(incident.trigger, 'evolution-failed');
        assert.deepEqual(incident.interruptedCalls, []);
      }
    },
  );
}
