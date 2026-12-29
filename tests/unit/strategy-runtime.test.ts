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
          await new Promise((resolve) => setImmediate(resolve));
          seen.push('step');
          ctx.state.n = 42;
        });
        const ready = ctx.once('resource', async () => {
          await new Promise((resolve) => setImmediate(resolve));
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
