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

import { RuntimeContext } from '../../src/contracts/index.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import type { JsonObject } from '../../src/contracts/index.js';
import type { PolicyContext } from '../../src/contracts/typescript-policy.js';
import { object } from '../../src/shared/json.js';
import { Policy } from '../../src/runtime/policy/index.js';
import type { PolicyOptions } from '../../src/runtime/policy/index.js';

function options(context: Context): PolicyOptions {
  return {
    input: {},
    config: {},
    application: {},
    context: new RuntimeContext().extend({
      signal: new AbortController().signal,
      event: {
        emit: context.emit.bind(context),
        parallel: context.parallel.bind(context),
        serial: context.serial.bind(context),
        bail: context.bail.bind(context),
        waterfall: context.waterfall.bind(context),
        on() {
          throw new Error('Unexpected subscription');
        },
      },
    }),
    invoke: async () => null,
    checkpoint: async () => {},
    events: {
      info: {
        experimentId: 'exp-events',
        policyScopeId: 'root',
        checkpointRef: 'exp-events',
      },
      diagnose: () => {},
    },
  };
}

test('invoke steps keep independent nested paths and emit completion only on success', async (t) => {
  const context = new Context();
  t.after(() => context.fiber.dispose());
  const steps: string[] = [];
  const calls: string[] = [];
  context.on('rsi/policy-step-completed', ({ stepPath }) => {
    steps.push(stepPath);
  });
  const policy = Policy.fromStrategy(
    {
      async run(ctx: PolicyContext) {
        return ctx.step('outer', async () => {
          await assert.rejects(
            ctx.invoke(
              'worker',
              {},
              { step: 'cancelled', signal: AbortSignal.abort() },
            ),
            { name: 'AbortError' },
          );
          return Promise.all([
            ctx.invoke('worker', { n: 1 }, { step: 'left' }),
            ctx.step('right', () => ctx.invoke('worker', { n: 2 })),
          ]);
        });
      },
    },
    'policy.ts',
    {
      contract() {
        throw new Error('Unexpected contract');
      },
    },
  );
  const output = await policy.execute({
    ...options(context),
    async invoke(_binding, input, path) {
      calls.push(path);
      return input;
    },
  });
  assert.deepEqual(output, [{ n: 1 }, { n: 2 }]);
  assert.equal(calls.length, 2);
  assert.match(calls[0]!, /^steps\/outer\/left\/call-/);
  assert.match(calls[1]!, /^steps\/outer\/right\/call-/);
  assert.equal(steps.pop(), 'outer');
  assert.deepEqual(steps.sort(), ['outer/left', 'outer/right']);
});

test('Session completion publishes its saved state before event delivery and recovery starts a new run', async (t) => {
  const context = new Context();
  t.after(() => context.fiber.dispose());
  const events: string[] = [];
  let persisted: JsonObject | undefined;
  const policy = Policy.fromStrategy(
    {
      id: 'policy.events',
      async run(ctx: PolicyContext) {
        if (!ctx.state.done)
          await ctx.session.run('search', async () => {
            ctx.state.done = true;
          });
        return { complete: true };
      },
    },
    'policy.ts',
    {
      contract() {
        throw new Error('Unexpected contract');
      },
    },
  );
  context.on('rsi/policy-started', (event) => {
    events.push('start:' + event.resumed);
    return undefined;
  });
  context.on('rsi/policy-boundary-completed', (event) => {
    events.push(event.boundary);
    if (event.boundary === 'session-completed') {
      assert.equal(object(object(persisted!.active).state).done, true);
      throw new Error('paused');
    }
    return undefined;
  });
  const execute = () =>
    policy.execute({
      ...options(context),
      restore: persisted,
      async checkpoint(data) {
        persisted = data;
      },
    });
  await assert.rejects(execute(), /paused/);
  assert.deepEqual(await execute(), { complete: true });
  assert.deepEqual(events, [
    'start:false',
    'session-completed',
    'start:true',
    'policy-completed',
  ]);
});
