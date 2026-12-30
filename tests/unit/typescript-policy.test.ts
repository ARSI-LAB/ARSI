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
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import {
  OperationRejectedError,
  RuntimeContext,
  type JsonObject,
} from '../../src/contracts/index.js';
import {
  definePolicy,
  jsonArray,
  jsonObject,
  type PolicyContext,
} from '../../src/contracts/typescript-policy.js';
import { Policy } from '../../src/runtime/policy/index.js';
import { object } from '../../src/shared/json.js';

function create(run: (ctx: PolicyContext) => Promise<JsonObject>) {
  return Policy.fromStrategy(
    definePolicy({ id: 'policy.test', run }),
    'policy.ts',
    {
      contract() {
        throw new Error('Unexpected contract');
      },
    },
  );
}
const options = (controller = new AbortController()) => ({
  application: { initialCandidate: 'base' },
  context: new RuntimeContext().extend({ signal: controller.signal }),
  async checkpoint() {},
});

test('JSON helpers narrow the original state containers and reject other values', () => {
  const state: JsonObject = { trial: { history: [] } };
  const trial = jsonObject(state.trial);
  jsonArray(trial.history).push(1);
  assert.deepEqual(state.trial, { history: [1] });
  assert.throws(() => jsonObject([]), /Expected a Policy object/);
  assert.throws(() => jsonObject(null), /Expected a Policy object/);
  assert.throws(() => jsonArray({}), /Expected a Policy array/);
});

test('a checkpoint drains siblings and preserves two independent equal calls', async () => {
  const paths: string[] = [];
  const trace: string[] = [];
  const policy = create(async (ctx) => {
    const requests = [0, 1].map(() => ctx.invoke('current', { value: 1 }));
    ctx.state.n = 2;
    await ctx.checkpoint('after');
    return { values: await Promise.all(requests) };
  });
  const result = await policy.execute({
    ...options(),
    async invoke(_alias, _input, path) {
      const index = paths.push(path);
      await setImmediate();
      trace.push('done');
      return { index };
    },
    async checkpoint(snapshot) {
      if (object(snapshot.active).label === 'after') trace.push('stored');
    },
  });
  assert.equal(new Set(paths).size, 2);
  assert.deepEqual(trace, ['done', 'done', 'stored']);
  assert.deepEqual(result, { values: [{ index: 1 }, { index: 2 }] });
});

test('confirmed business errors are recoverable but unknown outcomes cannot be swallowed', async () => {
  const policy = create(async (ctx) => {
    try {
      await ctx.invoke('trial', {});
    } catch {
      return { failed: true };
    }
    return { failed: false };
  });
  assert.deepEqual(
    await policy.execute({
      ...options(),
      async invoke() {
        throw new OperationRejectedError('invalid');
      },
    }),
    { failed: true },
  );
  await assert.rejects(
    policy.execute({
      ...options(),
      async invoke() {
        throw new Error('unknown outcome');
      },
    }),
    /unknown outcome/,
  );
});

test('explicit call cancellation is local and experiment cancellation prevents later publication', async () => {
  const controller = new AbortController();
  const policy = create(async (ctx) => {
    const signal = AbortSignal.abort();
    await ctx.invoke('cancelled', {}, { signal }).catch(() => {});
    await ctx.invoke('started', {}).catch(() => {});
    await ctx.checkpoint('aborted').catch(() => {});
    return {};
  });
  const calls: string[] = [];
  let saves = 0;
  await assert.rejects(
    policy.execute({
      ...options(controller),
      async invoke(name) {
        calls.push(name);
        controller.abort(new Error('cancelled'));
        return {};
      },
      async checkpoint() {
        saves++;
      },
    }),
    /cancelled/,
  );
  assert.deepEqual(calls, ['started']);
  assert.equal(saves, 1);
});
