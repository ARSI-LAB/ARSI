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
import { Policy } from '../../src/runtime/policy/index.js';
import {
  partialPolicyOutput,
  type PolicyExecutionOptions,
} from '../../src/runtime/policy/executor.js';
import type { JsonObject, JsonValue } from '../../src/contracts/index.js';
import { AgentDeliveryIncompleteError } from '../../src/contracts/runtime/errors.js';
import { object } from '../../src/shared/json.js';

const base = {
  schemaVersion: 'rsi.policy/v1',
  id: 'policy.test',
  input_schema: { type: 'object' },
  output_schema: true,
  state_schema: {
    type: 'object',
    properties: { count: { type: 'integer' } },
    additionalProperties: false,
  },
  state: { count: 0 },
  steps: [],
  output: '${{ state.count }}',
};
function options() {
  return {
    input: {},
    config: {},
    application: {},
    context: new RuntimeContext().extend({
      signal: new AbortController().signal,
    }),
    invoke: async (): Promise<JsonValue> => null,
    checkpoint: async (_value: JsonObject) => {},
  };
}

test('concat formats a revised proposal goal from State and still joins task lists', async () => {
  const policy = new Policy({
    ...base,
    steps: [
      {
        id: 'advance',
        type: 'state',
        state: { count: '${{ state.count + 1 }}' },
      },
    ],
    output: {
      goal: "${{ concat('Proposal round ', concat(state.count, ': check files')) }}",
      focus: "${{ concat('round-', state.count) }}",
      tasks: '${{ concat(input.first, input.second) }}',
    },
  });
  const input = { first: ['a'], second: ['b'] };
  assert.deepEqual(await policy.execute({ ...options(), input }), {
    goal: 'Proposal round 1: check files',
    focus: 'round-1',
    tasks: ['a', 'b'],
  });
  assert.deepEqual(input, { first: ['a'], second: ['b'] });
});

test('concat rejects incompatible operands without coercing them to text', async () => {
  const policy = new Policy({
    ...base,
    output: '${{ concat(input.a, input.b) }}',
  });
  const invalid: [JsonValue, JsonValue][] = [
    [[], 'text'],
    ['text', {}],
    [true, 'text'],
    ['text', null],
    [1, 2],
  ];
  for (const [a, b] of invalid) {
    await assert.rejects(
      policy.execute({ ...options(), input: { a, b } }),
      /expression\.concat/,
    );
  }
});

test('an unavailable foreach item leaves other items executable and survives checkpoint replay', async () => {
  const contract = {
    id: 'contract.work',
    input_schema: true,
    output_schema: true,
  };
  const policy = new Policy(
    {
      ...base,
      require: { work: { contract: contract.id } },
      steps: [
        {
          id: 'map',
          type: 'foreach',
          foreach: ['a', 'b', 'c'],
          as: 'entry',
          key: '${{ entry }}',
          concurrency: 2,
          steps: [
            {
              id: 'ask',
              type: 'invoke',
              use: 'work',
              with: { entry: '${{ entry }}' },
            },
            {
              id: 'consume',
              type: 'invoke',
              use: 'work',
              with: { value: '${{ steps.ask.output.value }}' },
            },
          ],
          output: '${{ steps.consume.output }}',
        },
        {
          id: 'first',
          type: 'invoke',
          use: 'work',
          with: { checked: '${{ steps.map.output[0].value }}' },
        },
        {
          id: 'missing',
          type: 'invoke',
          use: 'work',
          with: { checked: '${{ steps.map.output[1] }}' },
        },
        {
          id: 'whole',
          type: 'invoke',
          use: 'work',
          with: { checked: '${{ steps.map.output }}' },
        },
        { id: 'after', type: 'state', state: { count: 1 } },
      ],
      output: {
        first: '${{ steps.first.output.checked }}',
        last: '${{ steps.map.output[2].value }}',
        after: '${{ steps.after.output.count }}',
        completed: '${{ steps.first.status }}',
        partial: '${{ steps.map.status }}',
        unavailable: '${{ steps.missing.status }}',
        reason: '${{ steps.missing.reason }}',
      },
    },
    { contracts: { contract: () => contract } },
  );
  const consumed: JsonValue[] = [];
  let snapshot: JsonObject | undefined;
  const settings = {
    ...options(),
    checkpoint: async (value: JsonObject) => {
      snapshot = value;
    },
    invoke: async (_name: string, input: JsonValue): Promise<JsonValue> => {
      const value = object(input);
      if (value.entry === 'b')
        throw new AgentDeliveryIncompleteError('invalid item b');
      if (value.entry) return { value: value.entry };
      if (Object.hasOwn(value, 'checked')) return value;
      consumed.push(value.value!);
      return value;
    },
  };
  const result = object(await policy.execute(settings));
  assert.match(String(result.reason), /invalid item b/);
  const expected = {
    first: 'a',
    last: 'c',
    after: 1,
    completed: 'completed',
    partial: 'partial',
    unavailable: 'unavailable',
    reason: result.reason,
  };
  assert.deepEqual(result, expected);
  assert.deepEqual(consumed.sort(), ['a', 'c']);
  assert.ok(snapshot);
  const journal = object(snapshot.journal);
  assert.equal(object(object(journal['steps/map']).result).kind, 'partial');
  for (const id of ['missing', 'whole'])
    assert.match(
      String(object(object(journal['steps/' + id]).result).reason),
      /invalid item b/,
    );
  assert.deepEqual(
    await policy.execute({
      ...settings,
      restore: snapshot,
      invoke: async () =>
        assert.fail('checkpointed items should not run twice'),
    }),
    expected,
  );
});

test('a checkpoint projection reports unavailable and unfinished steps', async () => {
  const contract = {
    id: 'contract.work',
    input_schema: true,
    output_schema: true,
  };
  const policy = new Policy(
    {
      ...base,
      require: { work: { contract: contract.id } },
      steps: ['ready', 'missing', 'pending'].map((id) => ({
        id,
        type: 'invoke',
        use: 'work',
        with: id,
      })),
      partial_output: {
        schema: true,
        value: {
          ready: '${{ steps.ready.status }}',
          readyOutput: '${{ steps.ready.output }}',
          missing: '${{ steps.missing.status }}',
          missingReason: '${{ steps.missing.reason }}',
          missingOutput: '${{ steps.missing.output }}',
          pending: '${{ steps.pending.status }}',
          pendingOutput: '${{ steps.pending.output }}',
        },
      },
    },
    { contracts: { contract: () => contract } },
  );
  let snapshot: JsonObject | undefined;
  const settings = {
    ...options(),
    async checkpoint(value: JsonObject) {
      snapshot = value;
    },
    async invoke(_name: string, input: JsonValue) {
      if (input === 'missing')
        throw new AgentDeliveryIncompleteError('Selection is missing');
      if (input === 'pending') throw new Error('Interrupted before output');
      return 'retained';
    },
  };
  await assert.rejects(policy.execute(settings), /Interrupted before output/);
  assert.ok(snapshot);
  assert.deepEqual(partialPolicyOutput(policy, settings, snapshot), {
    ready: 'completed',
    readyOutput: 'retained',
    missing: 'unavailable',
    missingReason: 'steps/missing: Selection is missing',
    missingOutput: null,
    pending: 'pending',
    pendingOutput: null,
  });
});

test('explicit state, independent execution, lazy input defaults and loop output use the outer scope', async () => {
  const policy = new Policy({
    ...base,
    input_schema: { type: 'object', required: ['value'] },
    input: { value: '${{ application.missing }}' },
    steps: [
      {
        id: 'repeat',
        type: 'loop',
        maxIterations: 3,
        steps: [
          {
            id: 'advance',
            type: 'state',
            state: { count: '${{ state.count + 1 }}' },
          },
        ],
        output: '${{ state.count }}',
      },
    ],
    output: '${{ steps.repeat.output }}',
  });
  assert.equal(await policy.execute({ ...options(), input: { value: 1 } }), 3);
  assert.equal(await policy.execute({ ...options(), input: { value: 2 } }), 3);
});
test('large ranges and explicit foreach concurrency pass the former DSL ceilings', async () => {
  const policy = new Policy({
    ...base,
    steps: [
      {
        id: 'map',
        type: 'foreach',
        foreach: [1],
        as: 'entry',
        key: '${{ entry }}',
        concurrency: 65,
        steps: [],
      },
    ],
    output: '${{ length(range(0, 10001)) }}',
  });
  assert.equal(await policy.execute(options()), 10001);
});

test('Loop bounds accept safe integers above 100000 for literal and evaluated limits', async () => {
  for (const maxIterations of [
    Number.MAX_SAFE_INTEGER,
    '${{ input.maximum }}',
  ]) {
    const policy = new Policy({
      ...base,
      steps: [
        { id: 'repeat', type: 'loop', maxIterations, while: false, steps: [] },
      ],
    });
    assert.equal(
      await policy.execute({
        ...options(),
        input: { maximum: Number.MAX_SAFE_INTEGER },
      }),
      0,
    );
  }
});
test('journal recovery skips completed containers and replays control at the nearest loop', async () => {
  const policy = new Policy({
    ...base,
    steps: [
      {
        id: 'repeat',
        type: 'loop',
        maxIterations: 3,
        steps: [
          {
            id: 'advance',
            type: 'state',
            state: { count: '${{ state.count + 1 }}' },
          },
          {
            id: 'choose',
            type: 'if',
            if: '${{ state.count == 2 }}',
            then: {
              steps: [{ id: 'stop', type: 'control', control: 'break' }],
            },
          },
        ],
      },
      {
        id: 'after',
        type: 'state',
        state: { count: '${{ state.count + 10 }}' },
      },
    ],
  });
  let snapshot: JsonObject = {};
  let interrupted = false;
  const runOptions = {
    ...options(),
    checkpoint: async (value: JsonObject) => {
      snapshot = value;
      if (
        !interrupted &&
        JSON.stringify(value.journal).includes('"kind":"break"')
      ) {
        interrupted = true;
        throw new Error('durable interruption');
      }
    },
  };
  await assert.rejects(policy.execute(runOptions), /durable interruption/);
  assert.equal(await policy.execute({ ...runOptions, restore: snapshot }), 12);
  assert.equal(await policy.execute({ ...runOptions, restore: snapshot }), 12);
  await assert.rejects(
    policy.execute({ ...runOptions, restore: {} }),
    /checkpoint.*format/i,
  );
  await assert.rejects(
    policy.execute({
      ...runOptions,
      input: { changed: true },
      restore: snapshot,
    }),
    /identity/,
  );
});
test('dynamic parallel checks happen before dispatch and serial foreach can update state', async () => {
  const policy = new Policy({
    ...base,
    config_schema: {
      type: 'object',
      properties: { concurrency: { type: 'integer' } },
    },
    steps: [
      {
        id: 'each',
        type: 'foreach',
        foreach: [1, 2],
        as: 'item',
        key: '${{ item }}',
        concurrency: '${{ config.concurrency }}',
        steps: [
          {
            id: 'advance',
            type: 'state',
            state: { count: '${{ state.count + item }}' },
          },
        ],
        output: '${{ state.count }}',
      },
    ],
    output: '${{ steps.each.output }}',
  });
  assert.deepEqual(
    await policy.execute({ ...options(), config: { concurrency: 1 } }),
    [1, 3],
  );
  let checkpoints = 0;
  await assert.rejects(
    policy.execute({
      ...options(),
      config: { concurrency: 2 },
      checkpoint: async () => {
        checkpoints++;
      },
    }),
    /parallel/,
  );
  assert.equal(checkpoints, 0);
});
test('foreach preflights canonical keys and preserves source order', async () => {
  const definition = {
    ...base,
    steps: [
      {
        id: 'each',
        type: 'foreach',
        foreach: [
          { a: 1, b: 2 },
          { b: 2, a: 1 },
        ],
        as: 'item',
        key: '${{ item }}',
        steps: [],
        output: '${{ item }}',
      },
    ],
    output: '${{ steps.each.output }}',
  };
  await assert.rejects(
    new Policy(definition).execute(options()),
    /duplicate foreach key/,
  );
  assert.deepEqual(
    await new Policy({
      ...definition,
      steps: [{ ...definition.steps[0], foreach: [3, 1, 2], concurrency: 3 }],
    }).execute(options()),
    [3, 1, 2],
  );
});
test('state updates commit normalized defaults and invocation payloads have independent ownership', async () => {
  const contract = {
    id: 'contract.work',
    input_schema: true,
    output_schema: true,
  };
  const policy = new Policy(
    {
      ...base,
      state_schema: {
        type: 'object',
        properties: {
          payload: {
            type: 'object',
            properties: { injected: { type: 'integer', default: 2 } },
          },
        },
        additionalProperties: false,
      },
      state: { payload: { injected: 1 } },
      require: { work: { contract: contract.id } },
      steps: [
        { id: 'update', type: 'state', state: { payload: {} } },
        {
          id: 'call',
          type: 'invoke',
          use: 'work',
          with: '${{ state.payload }}',
        },
      ],
      output: { patch: '${{ steps.update.output }}', state: '${{ state }}' },
    },
    { contracts: { contract: () => contract } },
  );
  const result = await policy.execute({
    ...options(),
    invoke: async (_name, value) => {
      assert.deepEqual(value, { injected: 2 });
      (value as JsonObject).injected = 99;
      return null;
    },
  });
  assert.deepEqual(result, {
    patch: { payload: { injected: 2 } },
    state: { payload: { injected: 2 } },
  });
});
test('zero loops skip their condition and empty blocks return explicit null outputs', async () => {
  const policy = new Policy({
    ...base,
    steps: [
      {
        id: 'zero',
        type: 'loop',
        maxIterations: 0,
        while: '${{ input.unavailable }}',
        steps: [],
        output: '${{ state.count }}',
      },
      {
        id: 'branch',
        type: 'if',
        if: false,
        then: { steps: [], output: '${{ input.unavailable }}' },
      },
      {
        id: 'each',
        type: 'foreach',
        foreach: [1, 2],
        as: 'item',
        key: '${{ item }}',
        steps: [],
      },
    ],
    output: {
      zero: '${{ steps.zero.output }}',
      branch: '${{ steps.branch.output }}',
      each: '${{ steps.each.output }}',
    },
  });
  assert.deepEqual(await policy.execute(options()), {
    zero: 0,
    branch: null,
    each: [null, null],
  });
});
test('continue propagates through if, skips unfinished output and resets each iteration scope', async () => {
  const policy = new Policy({
    ...base,
    steps: [
      {
        id: 'repeat',
        type: 'loop',
        maxIterations: 3,
        while: '${{ state.count < 10 }}',
        steps: [
          {
            id: 'advance',
            type: 'state',
            state: { count: '${{ state.count + 1 }}' },
          },
          {
            id: 'branch',
            type: 'if',
            if: '${{ loop.index < 2 }}',
            then: {
              steps: [{ id: 'next', type: 'control', control: 'continue' }],
              output: '${{ input.unavailable }}',
            },
          },
          {
            id: 'after',
            type: 'state',
            state: { count: '${{ state.count + 10 }}' },
          },
        ],
      },
    ],
  });
  assert.equal(await policy.execute(options()), 13);
});
test('incomplete containers reuse committed external calls on recovery and changed definitions reject snapshots', async () => {
  const contract = {
    id: 'contract.work',
    input_schema: true,
    output_schema: true,
  };
  const definition = {
    ...base,
    require: { work: { contract: contract.id } },
    steps: [
      {
        id: 'repeat',
        type: 'loop',
        maxIterations: 2,
        steps: [
          { id: 'work', type: 'invoke', use: 'work' },
          {
            id: 'advance',
            type: 'state',
            state: { count: '${{ state.count + steps.work.output }}' },
          },
        ],
      },
    ],
  };
  const policy = new Policy(definition, {
    contracts: { contract: () => contract },
  });
  let snapshot: JsonObject = {};
  let interrupted = false;
  let calls = 0;
  const runOptions = {
    ...options(),
    invoke: async () => {
      calls++;
      return 1;
    },
    checkpoint: async (value: JsonObject) => {
      snapshot = value;
      if (
        !interrupted &&
        (value.journal as JsonObject)['steps/repeat/iteration-0/work']
      ) {
        interrupted = true;
        throw new Error('call committed');
      }
    },
  };
  await assert.rejects(policy.execute(runOptions), /call committed/);
  assert.equal(calls, 1);
  assert.equal(await policy.execute({ ...runOptions, restore: snapshot }), 2);
  assert.equal(calls, 2);
  assert.equal(await policy.execute({ ...runOptions, restore: snapshot }), 2);
  assert.equal(calls, 2);
  await assert.rejects(
    new Policy(
      { ...definition, output: 99 },
      { contracts: { contract: () => contract } },
    ).execute({ ...runOptions, restore: snapshot }),
    /identity/,
  );
});
test('foreach waits for launched branches after failure and dispatches no further items', async () => {
  const contract = {
    id: 'contract.work',
    input_schema: true,
    output_schema: true,
  };
  const policy = new Policy(
    {
      ...base,
      require: { work: { contract: contract.id } },
      steps: [
        {
          id: 'each',
          type: 'foreach',
          foreach: [0, 1, 2, 3],
          as: 'item',
          key: '${{ item }}',
          concurrency: 2,
          steps: [
            { id: 'work', type: 'invoke', use: 'work', with: '${{ item }}' },
          ],
        },
      ],
    },
    { contracts: { contract: () => contract } },
  );
  let release!: () => void;
  let started!: () => void;
  const launched = new Promise<void>((resolve) => {
    started = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const dispatched: JsonValue[] = [];
  let settled = false;
  const running = policy
    .execute({
      ...options(),
      invoke: async (_name, value) => {
        dispatched.push(value);
        if (value === 0) throw new Error('branch failure');
        started();
        await gate;
        return null;
      },
    })
    .finally(() => {
      settled = true;
    });
  await launched;
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  assert.deepEqual(dispatched, [0, 1]);
  release();
  await assert.rejects(running, /branch failure/);
  assert.deepEqual(dispatched, [0, 1]);
});
test('the compiler rejects the retired Reflection step', () => {
  assert.throws(
    () =>
      new Policy({ ...base, steps: [{ id: 'reflect', type: 'reflection' }] }),
    /unknown step type reflection/,
  );
});
test('failed state validation preserves the previous state and nested values despite conditional defaults', async (t) => {
  const { StateStep } = await import('../../src/runtime/policy/index.js');
  const execute = StateStep.prototype.execute;
  let before: JsonObject | undefined;
  let after: JsonObject | undefined;
  StateStep.prototype.execute = async function (context) {
    before = context.state;
    try {
      return await execute.call(this, context);
    } finally {
      after = context.state;
    }
  };
  t.after(() => {
    StateStep.prototype.execute = execute;
  });
  const policy = new Policy({
    ...base,
    state_schema: {
      type: 'object',
      properties: {
        active: { type: 'boolean' },
        count: { type: 'integer' },
        payload: { type: 'object' },
      },
      additionalProperties: false,
      allOf: [
        {
          if: { properties: { active: { const: true } } },
          then: {
            properties: {
              payload: {
                properties: { injected: { type: 'integer', default: 2 } },
              },
            },
          },
        },
      ],
    },
    state: { active: false, count: 0, payload: {} },
    steps: [
      {
        id: 'invalid',
        type: 'state',
        state: { active: true, count: 'invalid' },
      },
    ],
  });
  let checkpoints = 0;
  await assert.rejects(
    policy.execute({
      ...options(),
      checkpoint: async () => {
        checkpoints++;
      },
    }),
    /policy.state/,
  );
  assert.equal(after, before);
  assert.deepEqual(after, { active: false, count: 0, payload: {} });
  assert.equal(checkpoints, 0);
});
test('state fields declared by patternProperties accept valid updates and enforce value types', async () => {
  const policy = new Policy({
    schemaVersion: 'rsi.policy/v1',
    id: 'policy.pattern-state',
    input_schema: { type: 'object' },
    output_schema: { type: 'integer' },
    state_schema: {
      type: 'object',
      patternProperties: { '^metric_': { type: 'integer' } },
      additionalProperties: false,
    },
    state: { metric_score: 0 },
    steps: [{ id: 'update', type: 'state', state: { metric_score: 1 } }],
    output: '${{ state.metric_score }}',
  });
  assert.equal(await policy.execute(options()), 1);
  const invalid = policy.toJSON();
  invalid.steps = [
    { id: 'update', type: 'state', state: { metric_score: 'invalid' } },
  ];
  await assert.rejects(new Policy(invalid).execute(options()), /integer/);
});

test('standalone invocation validates external IO while the internal controlled bridge preserves ownership and cancellation', async () => {
  const { executeControlledPolicy } = await import(
    '../../src/runtime/policy/executor.js'
  );
  const contract = {
    id: 'contract.work',
    input_schema: {
      type: 'object',
      required: ['value'],
      properties: { value: { type: 'integer' } },
    },
    output_schema: { type: 'integer' },
  };
  const policy = new Policy(
    {
      ...base,
      require: { work: { contract: contract.id } },
      steps: [{ id: 'one', type: 'invoke', use: 'work', with: { value: 1 } }],
      output: '${{ steps.one.output }}',
    },
    { contracts: { contract: () => contract } },
  );
  await assert.rejects(
    policy.execute({ ...options(), invoke: async () => 'invalid' }),
    /work.output/,
  );
  const payload = { output: 1 };
  const result = await executeControlledPolicy(policy, {
    ...options(),
    invoke: async (_name, input) => {
      (input as JsonObject).value = 9;
      return payload;
    },
  });
  assert.deepEqual(result, payload);
  assert.notEqual(result, payload);
  assert.deepEqual(policy.steps[0]!.toJSON().with, { value: 1 });
  const controller = new AbortController();
  await assert.rejects(
    executeControlledPolicy(policy, {
      ...options(),
      context: new RuntimeContext().extend({ signal: controller.signal }),
      invoke: async () => {
        controller.abort(new Error('cancelled'));
        return 1;
      },
    }),
    /cancelled/,
  );
});

test('standalone invocation preserves the options receiver', async () => {
  const contract = {
    id: 'contract.work',
    input_schema: true,
    output_schema: true,
  };
  const policy = new Policy(
    {
      ...base,
      require: { work: { contract: contract.id } },
      steps: [{ id: 'call', type: 'invoke', use: 'work' }],
      output: '${{ steps.call.output }}',
    },
    { contracts: { contract: () => contract } },
  );
  assert.equal(
    await policy.execute({
      ...options(),
      application: { value: 7 },
      async invoke() {
        return this.application.value!;
      },
    }),
    7,
  );
});

test('snapshot checkpoint callbacks preserve the options receiver', async () => {
  const policy = new Policy(base);
  const snapshots: JsonObject[] = [];
  await policy.execute({
    ...options(),
    application: { value: 7 },
    async checkpoint(snapshot) {
      assert.equal(this.application.value, 7);
      snapshots.push(snapshot);
    },
  });
  assert.equal(snapshots.length, 1);
});

test('cancellation after standalone invocation takes precedence over invalid output', async () => {
  const contract = {
    id: 'contract.work',
    input_schema: true,
    output_schema: { type: 'integer' },
  };
  const policy = new Policy(
    {
      ...base,
      require: { work: { contract: contract.id } },
      steps: [{ id: 'call', type: 'invoke', use: 'work' }],
    },
    { contracts: { contract: () => contract } },
  );
  const controller = new AbortController();
  const reason = new Error('cancelled during invocation');
  await assert.rejects(
    policy.execute({
      ...options(),
      context: new RuntimeContext().extend({ signal: controller.signal }),
      async invoke() {
        controller.abort(reason);
        return 'invalid';
      },
    }),
    (error: unknown) => error === reason,
  );
});

test('Policy.execute supports subclass overrides', async () => {
  class CustomPolicy extends Policy {
    override async execute(
      settings: PolicyExecutionOptions,
    ): Promise<JsonValue> {
      return { input: settings.input!, config: settings.config! };
    }
  }
  const policy = new CustomPolicy(base);
  assert.deepEqual(
    await policy.execute({
      ...options(),
      input: { value: 1 },
      config: { option: 2 },
    }),
    {
      input: { value: 1 },
      config: { option: 2 },
    },
  );
});
