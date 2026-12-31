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

import { object } from '../../src/shared/json.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { RuntimeContext, type JsonObject } from '../../src/contracts/index.js';
import {
  definePolicy,
  type PolicyContext,
} from '../../src/contracts/typescript-policy.js';
import { Policy } from '../../src/runtime/policy/policy.js';
import { StrategyHead } from '../../src/runtime/policy/strategy-head.js';
import {
  runStrategy,
  StrategyExecution,
  type StrategyHost,
} from '../../src/runtime/policy/strategy-runner.js';

const resolver = {
  contract() {
    throw new Error('unexpected contract');
  },
};
function strategy(run: (ctx: PolicyContext) => Promise<JsonObject>) {
  return Policy.fromStrategy(
    definePolicy({ id: 'policy.sample', run }),
    '/test/policy.ts',
    resolver,
  );
}
const context = () =>
  new RuntimeContext().extend({ signal: new AbortController().signal });
test('new execution can diverge after a checkpoint, reuses explicit initialization and counts only successful Sessions', async () => {
  let saved: JsonObject | undefined;
  let interrupted = true;
  let starts = 0;
  const paths: string[] = [];
  const policy = strategy(async (ctx) => {
    const init = await ctx.once('init', async () => ++starts);
    if (interrupted) {
      await ctx.session.run('repeat', async () => {
        ctx.state.n = 3;
        await ctx.checkpoint('trial');
        throw new Error('interrupted');
      });
    }
    await ctx.session.run('repeat', async () => {
      await Promise.all(
        ['x', 'y'].map((name) =>
          ctx.step(name, async () => {
            await ctx.invoke('trial', { init });
          }),
        ),
      );
      ctx.state.n = Number(ctx.state.n) + 1;
    });
    await ctx.session.run('repeat', async () => {
      ctx.state.n = Number(ctx.state.n) + 1;
    });
    return { n: ctx.state.n };
  });
  const run = () =>
    policy.execute({
      application: { initialCandidate: 'base' },
      context: context(),
      restore: saved,
      async checkpoint(snapshot) {
        saved = snapshot;
      },
      async invoke(_binding, _input, path) {
        paths.push(path);
        return {};
      },
    });
  await assert.rejects(run(), /interrupted/);
  interrupted = false;
  assert.deepEqual(await run(), { n: 5 });
  assert.equal(starts, 1);
  assert.equal(new StrategyHead(saved, async () => {}).active?.completed, 2);
  assert.equal(new Set(paths).size, 2);
  assert.match(paths[0]!, /\/x\//);
  assert.match(paths[1]!, /\/y\//);
});
test('handoff fences a caught signal and waits for finally before starting new code', async () => {
  const order: string[] = [];
  const head = new StrategyHead(undefined, async () => {});
  const old = strategy(async (ctx) => {
    await ctx.yield();
    ctx.state.n = 5;
    try {
      await ctx.safePoint();
    } catch {
      await assert.rejects(ctx.invoke('escaped', {}), /retired/);
    } finally {
      await Promise.resolve();
      order.push('exit');
    }
    return { stale: true };
  });
  const next = strategy(async (ctx) => {
    order.push('start');
    return { n: ctx.state.n };
  });
  const result = await runStrategy(old, {
    application: { initialCandidate: 'c' },
    context: context(),
    checkpoint: async () => {},
    invoke: async () => {
      throw new Error('unexpected call');
    },
    strategy: {
      head,
      execution: new StrategyExecution(),
      revision: 'R0',
      async coordinate(kind) {
        if (kind === 'yield')
          await head.submit({
            id: 'p',
            parent: 'R0',
            revision: 'R1',
            sourceRef: 'r',
          });
      },
      async prepare(_proposal, current) {
        return {
          policy: next,
          snapshot: { ...current, revision: 'R1' },
          publish: async () => {
            order.push('publish');
          },
          dispose: async () => {},
        };
      },
    },
  });
  assert.deepEqual(result, { n: 5 });
  assert.deepEqual(order, ['exit', 'publish', 'start']);
  assert.equal(head.active?.revision, 'R1');
});

test(
  'a safe point inside a Step drains sibling callbacks and once initialization without waiting on its own stack',
  { timeout: 5000 },
  async () => {
    const seen: string[] = [];
    const policy = strategy(async (ctx) => {
      await ctx.step('outer', async () => {
        const delayed = ctx.step('other', async () => {
          await setImmediate();
          seen.push('step');
          ctx.state.n = 42;
        });
        const ready = ctx.once('resource', async () => {
          await setImmediate();
          seen.push('init');
          return 'ready';
        });
        await ctx.step('inner', () => ctx.safePoint());
        seen.push('saved');
        await Promise.all([delayed, ready]);
      });
      return { result: ctx.state.n };
    });
    let head: JsonObject = {};
    const result = await policy.execute({
      application: { initialCandidate: 'base' },
      context: context(),
      async checkpoint(next) {
        head = next;
      },
      async invoke() {
        return {};
      },
    });
    assert.deepEqual(seen, ['step', 'init', 'saved']);
    assert.deepEqual(result, { result: 42 });
    assert.equal(object(object(head.active).state).n, 42);
    assert.equal(object(object(head.active).once).resource, 'ready');
  },
);

test(
  'parallel Steps can share one initialization without waiting on each other',
  { timeout: 5000 },
  async () => {
    let count = 0;
    const policy = strategy(async (ctx) => {
      const values = await Promise.all(
        ['a', 'b'].map((name) =>
          ctx.step(name, () => ctx.once('key', async () => ++count)),
        ),
      );
      return { values };
    });
    const result = await policy.execute({
      application: { initialCandidate: 'base' },
      context: context(),
      async checkpoint() {},
      async invoke() {
        return {};
      },
    });
    assert.deepEqual(result, { values: [1, 1] });
    assert.equal(count, 1);
  },
);

test(
  'coordination drains late descendants and rejects overlapping boundaries and fresh work',
  { timeout: 5000 },
  async () => {
    const calls: string[] = [];
    const head = new StrategyHead(undefined, async () => {});
    const policy = strategy(async (ctx) => {
      const pending: Promise<void>[] = [];
      const sibling = ctx.step('sibling', async () => {
        await setImmediate();
        await assert.rejects(ctx.checkpoint(), /coordination.*in progress/i);
        await ctx.invoke('sample', {});
        pending.push(
          ctx.step('evaluate', async () => {
            await setImmediate();
            const result = await ctx.invoke('score', {});
            ctx.state.best = result.value;
          }),
        );
      });
      const saved = ctx.step('saver', () => ctx.safePoint());
      await assert.rejects(
        ctx.invoke('new', {}),
        /during Strategy coordination/,
      );
      await Promise.all([sibling, saved]);
      assert.equal(head.active?.state.best, 10);
      await Promise.all(pending);
      return {};
    });
    await runStrategy(policy, {
      application: {},
      context: context(),
      strategy: { revision: 'R0', head, execution: new StrategyExecution() },
      async invoke(name) {
        calls.push(name);
        return { value: 10 };
      },
    });
    assert.deepEqual(calls, ['sample', 'score']);
  },
);

function pendingRevision(
  next: Policy,
  order: string[],
  hooks: { preparing?(): Promise<void>; release?(): void } = {},
): StrategyHost {
  const head = new StrategyHead(undefined, async () => {});
  let prepared = false;
  return {
    head,
    execution: new StrategyExecution(),
    revision: 'R0',
    async coordinate(kind) {
      if (kind === 'safe-point')
        await head.submit({
          id: 'p',
          parent: 'R0',
          revision: 'R1',
          sourceRef: 'r',
        });
    },
    async drain() {
      if (!prepared) return;
      order.push('release');
      prepared = false;
      hooks.release?.();
    },
    async prepare(_pending, current) {
      await hooks.preparing?.();
      prepared = true;
      return {
        snapshot: { ...current, revision: 'R1' },
        policy: next,
        async publish() {
          order.push('publish');
        },
        async dispose() {
          order.push('dispose');
        },
      };
    },
  };
}

async function unexpectedCall(): Promise<never> {
  throw new Error('unexpected call');
}

test(
  'handoff retires the open attempt and waits for the initiating callbacks and leases to exit',
  { timeout: 5000 },
  async () => {
    const order: string[] = [];
    const attempts = new Map<string, JsonObject>();
    let sessionId = '';
    const old = strategy(async (ctx) => {
      await ctx.session.start('open');
      sessionId = ctx.session.current;
      let unwind!: () => void;
      const exiting = new Promise<void>((resolve) => {
        unwind = resolve;
      });
      try {
        await Promise.race([
          ctx.step('outer', () =>
            ctx.step('inner', async () => {
              try {
                await ctx.safePoint();
              } finally {
                unwind();
                await setImmediate();
                await assert.rejects(ctx.invoke('stale', {}), /retired/);
                order.push('step exit');
              }
            }),
          ),
          exiting,
        ]);
        return { stale: true };
      } finally {
        order.push('policy exit');
      }
    });
    const next = strategy(async (ctx) => {
      order.push('start');
      assert.equal(ctx.session.resumable?.id, sessionId);
      await ctx.session.resume(sessionId);
      await ctx.session.end();
      return { resumed: true };
    });
    const host = pendingRevision(next, order);
    host.record = async (id, record) => {
      attempts.set(id, record);
    };
    assert.deepEqual(
      await runStrategy(old, {
        application: {},
        context: context(),
        invoke: unexpectedCall,
        strategy: host,
      }),
      { resumed: true },
    );
    assert.deepEqual(order, [
      'policy exit',
      'step exit',
      'release',
      'publish',
      'start',
    ]);
    assert.deepEqual(
      [...attempts.values()].map(({ id, revision, status }) => ({
        id,
        revision,
        status,
      })),
      [
        { id: sessionId, revision: 'R0', status: 'interrupted' },
        { id: sessionId, revision: 'R1', status: 'completed' },
      ],
    );
    assert.equal(host.head.active?.completed, 1);
  },
);

test('cancellation while waiting for leases leaves the prior head active and releases prepared resources once', async () => {
  const controller = new AbortController();
  const order: string[] = [];
  const policy = strategy(async (ctx) => {
    await ctx.safePoint();
    throw new Error('unexpected continuation');
  });
  const host = pendingRevision(policy, order, {
    release: () => controller.abort(new Error('stop during release')),
  });
  await assert.rejects(
    runStrategy(policy, {
      application: {},
      context: new RuntimeContext().extend({ signal: controller.signal }),
      invoke: unexpectedCall,
      strategy: host,
    }),
    /stop during release/,
  );
  assert.deepEqual(order, ['release', 'dispose']);
  assert.equal(host.head.active?.revision, 'R0');
  assert.equal(host.head.pending?.id, 'p');
});

test('normal return waits for unfinished Step work and drains its child calls', async () => {
  const order: string[] = [];
  const policy = strategy(async (ctx) => {
    await Promise.race([
      ctx.step('late', async () => {
        await setImmediate();
        await ctx.invoke('tail', {});
      }),
      Promise.resolve(),
    ]);
    return {};
  });
  await runStrategy(policy, {
    application: {},
    context: context(),
    strategy: {
      revision: 'R0',
      head: new StrategyHead(undefined, async () => {}),
      execution: new StrategyExecution(),
      async coordinate(kind) {
        order.push(kind);
      },
    },
    async invoke(name) {
      order.push(name);
      return {};
    },
  });
  assert.deepEqual(order, ['tail', 'policy-completed']);
});

test('failing while a parallel safe point prepares a revision releases it before returning', async () => {
  const order: string[] = [];
  let started!: () => void;
  const preparing = new Promise<void>((resolve) => {
    started = resolve;
  });
  const current = strategy(async (ctx) => {
    await Promise.race([ctx.safePoint(), preparing]);
    throw new Error('parallel failure');
  });
  const host = pendingRevision(current, order, {
    async preparing() {
      started();
      await setImmediate();
    },
  });
  await assert.rejects(
    runStrategy(current, {
      application: {},
      context: context(),
      invoke: unexpectedCall,
      strategy: host,
    }),
    /parallel failure/,
  );
  assert.deepEqual(order, ['dispose']);
  assert.equal(host.head.active?.revision, 'R0');
});

test('only standalone initialization fills Policy defaults, managed revisions keep the supplied config', async () => {
  const policy = Policy.fromStrategy(
    definePolicy({
      id: 'policy.config',
      config: { samples: 5 },
      async run(ctx) {
        return { ...ctx.config };
      },
    }),
    '/test/policy.ts',
    resolver,
  );
  const options = {
    application: {},
    config: {},
    context: context(),
    invoke: unexpectedCall,
    async checkpoint() {},
  };
  assert.deepEqual(await policy.execute(options), { samples: 5 });
  assert.deepEqual(
    await policy.execute({
      ...options,
      strategy: {
        revision: 'R1',
        head: new StrategyHead(undefined, async () => {}),
        execution: new StrategyExecution(),
      },
    }),
    {},
  );
});
