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

import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Manager } from '../../src/runtime/manager/index.js';
import { managerFixture } from '../helpers/manager-fixture.js';

for (const status of ['succeeded', 'failed', 'cancelled']) {
  test(`progress writes coalesce without delaying safe points and settle during cleanup (${status})`, async (t) => {
    const controller = new AbortController();
    const fixture = await managerFixture(
      async () => {
        if (status === 'cancelled') controller.abort(new Error('cancel trial'));
        if (status === 'failed') throw new Error('failed trial');
        return {};
      },
      {
        policy: {
          body: `
            ctx.reportProgress({ name: 'trials', current: 1 });
            await Promise.resolve();
            for (let current = 2; current <= 100; current++)
              ctx.reportProgress({ name: 'trials', current });
            await ctx.safePoint();
            return ctx.invoke('driver', {});
          `,
        },
      },
    );
    t.after(fixture.dispose);
    const store = fixture.manager.records('test');
    const write = store.write.bind(store);
    const reports: number[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let published = false;
    let blocked = false;
    let flushed = false;
    store.write = async (kind, id, value) => {
      if (kind === 'strategy-progress') {
        reports.push(Number(value.current));
        if (reports.length === 1) {
          // If a boundary waits for progress, let the test report the deadlock.
          const timer = setTimeout(release, 5000);
          await gate;
          clearTimeout(timer);
          blocked = !published;
          throw new Error('progress write unavailable');
        }
      }
      await write(kind, id, value);
      if (kind === 'experiments' && value.status === status) {
        published = true;
        release();
      }
      if (kind === 'strategy-progress') flushed = true;
    };
    const run = fixture.manager.run(
      join(fixture.manager.rootDirectory, 'recipe.yaml'),
      {
        id: 'test',
        signal: controller.signal,
      },
    );
    if (status === 'succeeded') assert.equal((await run).status, status);
    else await assert.rejects(run, /trial/);
    assert.equal(blocked, false);
    assert.equal(flushed, true);
    assert.deepEqual(reports, [1, 100]);
    assert.equal((await store.read('strategy-progress', 'test')).current, 100);
    assert.ok(
      (await store.list('event-diagnostics')).some(
        (entry) => entry.eventName === 'strategy.progress',
      ),
    );
  });
}

test('Manager reports settled cleanup errors and releases the lock after explicit reconciliation', async () => {
  let disposals = 0;
  const fixture = await managerFixture(async () => ({ done: true }), {
    async disposeDriver() {
      disposals++;
      throw new Error('external cleanup failed');
    },
  });
  try {
    assert.equal((await fixture.run()).status, 'succeeded');
    await assert.rejects(fixture.manager.dispose(), /cleanup failed/i);
    await assert.rejects(fixture.manager.dispose(), /cleanup failed/i);
    assert.equal(disposals, 1);
    const recipe = join(fixture.manager.rootDirectory, 'recipe.yaml');
    await assert.rejects(
      fixture.manager.run(recipe, { id: 'test', resume: true }),
      /lock/i,
    );
    await fixture.manager.reconcileCleanup('test');
    assert.equal(
      (await fixture.manager.facts.read('cleanup', 'test')).status,
      'reconciled',
    );
    assert.equal(
      (await fixture.manager.run(recipe, { id: 'test', resume: true })).status,
      'succeeded',
    );
    await fixture.manager.dispose();
    assert.equal(disposals, 1);
  } finally {
    await fixture.manager.reconcileCleanup('test');
    await fixture.dispose();
  }
});

test('Manager refuses cleanup reconciliation while disposal has not settled', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let disposals = 0;
  const fixture = await managerFixture(async () => ({}), {
    // The gate forces the pending state. After release, the same budget must
    // also cover real storage writes and lock removal on a busy CI runner.
    budget: { cleanupReserveMs: 500 },
    async disposeDriver() {
      disposals++;
      await gate;
    },
  });
  try {
    await fixture.run();
    await assert.rejects(
      fixture.manager.dispose(),
      (error: unknown) =>
        error instanceof AggregateError &&
        error.errors.some(
          (cause: unknown) =>
            cause instanceof Error &&
            /cleanup.*pending|deadline/i.test(cause.message),
        ),
    );
    await assert.rejects(fixture.manager.reconcileCleanup('test'), /pending/);
    assert.equal(disposals, 1);
    release();
    await fixture.manager.dispose();
    assert.equal(disposals, 1);
  } finally {
    release();
    await fixture.dispose();
  }
});

test('resume retries a failed call after its previous disposal settled with an error', async () => {
  let executions = 0;
  let disposals = 0;
  let allowDisposal!: () => void;
  let startDisposal!: () => void;
  const disposing = new Promise<void>((resolve) => {
    startDisposal = resolve;
  });
  const disposal = new Promise<void>((resolve) => {
    allowDisposal = resolve;
  });
  const fixture = await managerFixture(
    async () => {
      if (++executions === 1) throw new Error('worker failed');
      return { done: true };
    },
    {
      async disposeDriver() {
        if (++disposals === 1) {
          startDisposal();
          await disposal;
          throw new Error('disposal failed');
        }
      },
    },
  );
  try {
    const failedRun = assert.rejects(fixture.run(), /worker failed/);
    await Promise.race([disposing, failedRun]);
    const failed = await fixture.manager.get('test');
    assert.ok(failed.failedCall);
    const options = { id: 'test', resume: true };
    await assert.rejects(
      fixture.manager.run(String(failed.recipePath), options),
      { code: 'ELOCKED' },
    );
    allowDisposal();
    await failedRun;
    const cleanup = await fixture.manager.facts.read('cleanup', 'test');
    assert.equal(cleanup.status, 'failed');
    const result = await fixture.manager.run(
      String(failed.recipePath),
      options,
    );
    assert.deepEqual(result.output, { done: true });
    assert.equal((await fixture.manager.get('test')).failedCall, undefined);
    assert.equal(executions, 2);
    assert.equal(disposals, 2);
    assert.deepEqual(await fixture.manager.facts.list('cleanup-attempts'), [
      cleanup,
    ]);
  } finally {
    allowDisposal();
    await fixture.manager.reconcileCleanup('test');
    await fixture.dispose();
  }
});

test('another Manager cannot reconcile live cleanup ownership and can reconcile a persisted terminal record', async () => {
  let release!: () => void, started!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const disposing = new Promise<void>((resolve) => {
    started = resolve;
  });
  const fixture = await managerFixture(async () => ({}), {
    async disposeDriver() {
      started();
      await pending;
    },
  });
  const recovered = new Manager({
    registry: fixture.manager.options.registry,
    rootDirectory: fixture.manager.rootDirectory,
  });
  const running = fixture.run();
  try {
    await Promise.race([disposing, running]);
    await assert.rejects(recovered.reconcileCleanup('test'), /lock/i);
    assert.equal(
      (await fixture.manager.facts.read('cleanup', 'test')).status,
      'unconfirmed',
    );
    release();
    await running;
    await fixture.manager.dispose();
    assert.equal(
      (await fixture.manager.facts.read('cleanup', 'test')).status,
      'succeeded',
    );
    await fixture.manager.facts.write('cleanup', 'test', {
      experimentId: 'test',
      status: 'failed',
      error: 'previous process exited after external disposal failed',
    });
    await recovered.reconcileCleanup('test');
    assert.equal(
      (await fixture.manager.facts.read('cleanup', 'test')).status,
      'reconciled',
    );
    assert.equal((await fixture.manager.get('test')).status, 'succeeded');
  } finally {
    release();
    await running.catch(() => {});
    await recovered.dispose();
    await fixture.dispose();
  }
});

test('reconciliation persists before releasing ownership and concurrent retries never repeat disposal', async () => {
  let disposals = 0;
  const fixture = await managerFixture(async () => ({}), {
    async disposeDriver() {
      disposals++;
      throw new Error('cleanup needs confirmation');
    },
  });
  const write = fixture.manager
    .records('test')
    .write.bind(fixture.manager.records('test'));
  let failReconciliation = true;
  try {
    await fixture.run();
    fixture.manager.records('test').write = async (kind, id, value) => {
      if (
        kind === 'cleanup' &&
        id === 'test' &&
        value.status === 'reconciled' &&
        failReconciliation
      ) {
        failReconciliation = false;
        throw new Error('reconciliation receipt unavailable');
      }
      await write(kind, id, value);
    };
    await assert.rejects(
      fixture.manager.reconcileCleanup('test'),
      /receipt unavailable/,
    );
    const recipe = join(fixture.manager.rootDirectory, 'recipe.yaml');
    await assert.rejects(
      fixture.manager.run(recipe, { id: 'test', resume: true }),
      /lock/i,
    );
    assert.equal(
      (await fixture.manager.facts.read('cleanup', 'test')).status,
      'failed',
    );
    await Promise.all([
      fixture.manager.reconcileCleanup('test'),
      fixture.manager.reconcileCleanup('test'),
    ]);
    assert.equal(
      (await fixture.manager.facts.read('cleanup', 'test')).status,
      'reconciled',
    );
    assert.equal(disposals, 1);
  } finally {
    fixture.manager.records('test').write = write;
    await fixture.manager.reconcileCleanup('test');
    await fixture.dispose();
  }
});

for (const status of ['running', 'failed', 'cancelled', 'succeeded']) {
  test(`fresh Manager handles ${status} with previous unresolved cleanup`, async () => {
    let executions = 0;
    const fixture = await managerFixture(async () => {
      executions++;
      return {};
    });
    const recovered = new Manager({
      registry: fixture.manager.options.registry,
      rootDirectory: fixture.manager.rootDirectory,
    });
    try {
      await fixture.run();
      const previous = await fixture.manager.get('test');
      await fixture.manager.facts.write('experiments', 'test', {
        ...previous,
        status,
      });
      await fixture.manager.facts.write('cleanup', 'test', {
        experimentId: 'test',
        status: 'unconfirmed',
        error: 'prior process exited during cleanup',
      });
      const recipe = join(fixture.manager.rootDirectory, 'recipe.yaml');
      if (status === 'succeeded') {
        await assert.rejects(
          recovered.run(recipe, { id: 'test', resume: true }),
          /cleanup is unresolved/,
        );
        await recovered.reconcileCleanup('test');
      }
      assert.equal(
        (await recovered.run(recipe, { id: 'test', resume: true })).status,
        'succeeded',
      );
      assert.equal(executions, status === 'succeeded' ? 1 : 2);
      if (status !== 'succeeded')
        assert.equal(
          (await recovered.facts.list('cleanup-attempts'))[0]?.status,
          'unconfirmed',
        );
    } finally {
      await recovered.dispose();
      await fixture.dispose();
    }
  });
}

test('cleanup ownership is persisted before calling a plugin disposer', async () => {
  let inspected = false;
  const fixture = await managerFixture(async () => ({}), {
    async disposeDriver() {
      assert.equal(
        (await fixture.manager.facts.read('cleanup', 'test')).status,
        'unconfirmed',
      );
      inspected = true;
    },
  });
  try {
    await fixture.run();
    await fixture.manager.dispose();
    assert.equal(inspected, true);
  } finally {
    await fixture.manager.reconcileCleanup('test');
    await fixture.dispose();
  }
});

test('persisted cleanup can be reconciled after startup failed before creating an experiment record', async () => {
  const fixture = await managerFixture(async () => ({}));
  try {
    await fixture.manager.facts.write('cleanup', 'startup', {
      experimentId: 'startup',
      status: 'unconfirmed',
    });
    const recipe = join(fixture.manager.rootDirectory, 'recipe.yaml');
    await assert.rejects(
      fixture.manager.run(recipe, { id: 'startup' }),
      /cleanup is unresolved/,
    );
    await fixture.manager.reconcileCleanup('startup');
    await assert.rejects(fixture.manager.get('startup'), /ENOENT/);
    assert.equal(
      (await fixture.manager.run(recipe, { id: 'startup' })).status,
      'succeeded',
    );
    await fixture.manager.facts.write('cleanup', 'unknown', {
      experimentId: 'unknown',
      status: 'unconfirmed',
    });
    await fixture.manager.facts.write('experiments', 'unknown', {
      id: 'unknown',
      status: 'unrecognized',
    });
    await assert.rejects(
      fixture.manager.reconcileCleanup('unknown'),
      /status is unsupported/,
    );
    assert.equal(
      (await fixture.manager.facts.read('cleanup', 'unknown')).status,
      'unconfirmed',
    );
  } finally {
    await fixture.dispose();
  }
});

test('cleanup timeout cannot overwrite a committed successful cleanup receipt', async () => {
  let release!: () => void;
  const publication = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fixture = await managerFixture(async () => ({}), {
    budget: { cleanupReserveMs: 30 },
  });
  const write = fixture.manager
    .records('test')
    .write.bind(fixture.manager.records('test'));
  fixture.manager.records('test').write = async (kind, id, value) => {
    await write(kind, id, value);
    if (kind === 'cleanup' && id === 'test' && value.status === 'succeeded')
      await publication;
  };
  try {
    await fixture.run();
    release();
    await fixture.manager.dispose();
    assert.equal(
      (await fixture.manager.facts.read('cleanup', 'test')).status,
      'succeeded',
    );
  } finally {
    release();
    fixture.manager.records('test').write = write;
    await fixture.dispose();
  }
});

for (const failDiagnostic of [false, true]) {
  test(`failed instance release preserves the original failure and ownership (diagnostic failure: ${failDiagnostic})`, async (t) => {
    let instanceId = '';
    const fixture = await managerFixture(
      (ctx) =>
        ctx.withInstance('candidate-test', 'fake', async () => ({ ok: true })),
      {
        instanceActions: {
          async acquire(input) {
            return {
              action: 'acquire',
              instanceId: input.instanceId,
              execution: {},
            };
          },
          async release(input) {
            instanceId = input.instanceId;
            throw new Error('simulated release failure');
          },
        },
      },
    );
    const { manager } = fixture;
    t.after(async () => {
      await manager.reconcileCleanup('test');
      await fixture.dispose();
    });
    const store = manager.records('test');
    const write = store.write.bind(store);
    if (failDiagnostic)
      store.write = async (kind, key, value) => {
        if (kind === 'cleanup-diagnostics')
          throw new Error('diagnostic unavailable');
        await write(kind, key, value);
      };
    await assert.rejects(fixture.run(), /simulated release failure/);
    await assert.rejects(manager.dispose(), /cleanup failed/i);
    assert.ok(instanceId);
    const driver = (await store.list('calls')).find(
      (call) => call.bindingId === 'driver',
    );
    assert.equal(driver?.status, 'failed');
    assert.equal(driver.error, 'simulated release failure');
    const state = await store.read('cleanup', 'test');
    assert.equal(state.status, 'failed');
    assert.match(String(state.error), /simulated release failure/);
    if (failDiagnostic)
      assert.match(String(state.error), /diagnostic unavailable/);
    else
      assert.equal(
        (await store.read('cleanup-diagnostics', instanceId)).error,
        'simulated release failure',
      );
    assert.equal((await store.list('cleanup')).length, 1);
  });
}
