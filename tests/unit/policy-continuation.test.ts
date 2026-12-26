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
import { RuntimeContext, type JsonObject } from '../../src/contracts/index.js';
import { object } from '../../src/shared/json.js';
import { Policy } from '../../src/runtime/policy/policy.js';
import { PolicyContinuation } from '../../src/runtime/policy/continuation.js';

function increment(id: string, amount: number): JsonObject {
  return {
    type: 'state',
    id,
    state: { total: '${{ state.total + ' + amount + ' }}' },
  };
}
function definition(steps: JsonObject[]): Policy {
  return new Policy({
    schemaVersion: 'rsi.policy/v1',
    id: 'test.continuation',
    input_schema: { type: 'object' },
    output_schema: { type: 'object' },
    state_schema: {
      type: 'object',
      properties: { total: { type: 'integer' } },
      additionalProperties: false,
    },
    state: { total: 0 },
    steps,
    output: '${{ state }}',
  });
}
function list(block: JsonObject): JsonObject[] {
  assert.ok(Array.isArray(block.steps));
  return block.steps.map((step) => object(step));
}
function execute(
  policy: Policy,
  handle: (key: string, continuation: PolicyContinuation) => void,
  restore?: JsonObject,
  records: JsonObject[] = [],
) {
  const continuation = new PolicyContinuation();
  for (const record of records) continuation.restore(record);
  const context = new RuntimeContext().extend({
    signal: new AbortController().signal,
    event: {
      emit() {},
      async parallel() {},
      bail() {},
      on() {
        throw new Error('unexpected subscription');
      },
      async waterfall() {
        throw new Error('unexpected waterfall');
      },
      async serial(event) {
        if (event === 'rsi/policy-boundary-completed')
          handle(String(continuation.boundary.key), continuation);
      },
    },
  });
  let checkpoint: JsonObject = {};
  const result = policy.execute({
    continuation,
    application: {},
    context,
    invoke: async () => null,
    events: {
      info: {
        experimentId: 'continuation',
        policyScopeId: 'root',
        checkpointRef: 'test',
      },
      diagnose() {},
    },
    checkpoint: async (snapshot) => {
      checkpoint = snapshot;
    },
    restore,
    routing: {},
  });
  return { result, checkpoint: () => checkpoint };
}

for (const before of [true, false])
  test(
    'deleting the last completed step preserves a new step ' +
      (before ? 'before' : 'after') +
      ' the boundary',
    async () => {
      const policy = definition([
        increment('a', 1),
        increment('b', 2),
        increment('c', 4),
        increment('d', 8),
      ]);
      const records: JsonObject[] = [];
      const run = execute(policy, (key, progress) => {
        if (key !== 'steps/c/@step-completed') return;
        const draft = progress.draft();
        const [a, b, , marker, d] = list(draft);
        const x = increment('x', 16);
        const steps = [a!, b!, ...(before ? [x, marker!] : [marker!, x]), d!];
        assert.throws(
          () =>
            progress.prepare({
              ...draft,
              steps: steps.filter((s) => !s.boundary),
            }),
          /boundary/,
        );
        assert.throws(
          () => progress.prepare({ ...draft, steps: [a!, marker!, b!, x, d!] }),
          /crosses/,
        );
        if (before) {
          assert.throws(
            () =>
              progress.prepare({
                ...draft,
                steps: [
                  ...steps,
                  {
                    type: 'if',
                    id: 'optional',
                    if: false,
                    then: {
                      steps: [
                        {
                          id: 'read',
                          type: 'state',
                          state: { total: '${{ steps.x.output.total }}' },
                        },
                      ],
                    },
                  },
                ],
              }),
            /optional.*steps.x/,
          );
        }
        const change = progress.prepare({ ...draft, steps });
        records.push(change.record);
        progress.publish(change);
      });
      const expected = { total: before ? 15 : 31 };
      assert.deepEqual(await run.result, expected);
      assert.deepEqual(
        await execute(
          policy,
          () => assert.fail('replayed boundary'),
          run.checkpoint(),
          records,
        ).result,
        expected,
      );
    },
  );

test('nested loop and chosen branch continue inside out and replay with the new loop limit', async () => {
  const policy = definition([
    {
      type: 'loop',
      id: 'search',
      maxIterations: 3,
      steps: [
        {
          type: 'if',
          id: 'resolve',
          if: true,
          then: {
            steps: [
              {
                type: 'loop',
                id: 'retry',
                maxIterations: 2,
                steps: [increment('repair', 1)],
              },
            ],
          },
        },
        increment('measure', 10),
      ],
    },
  ]);
  const records: JsonObject[] = [];
  const order: string[] = [];
  const run = execute(policy, (key, progress) => {
    if (key.endsWith('/@step-completed')) order.push(key.split('/').at(-2)!);
    if (
      key !==
      'steps/search/iteration-2/resolve/then/retry/iteration-1/repair/@step-completed'
    )
      return;
    const draft = progress.draft();
    const search = list(draft)[0]!;
    const resolve = list(search)[0]!;
    const retry = list(object(resolve.then))[0]!;
    const invalid = structuredClone(draft);
    list(invalid)[0]!.steps = [];
    assert.throws(() => progress.prepare(invalid), /container|boundary/);
    retry.steps = [...list(retry), increment('recheck', 100)];
    search.steps = [
      ...list(search).slice(0, 2),
      increment('check', 1000),
      increment('measure', 10),
    ];
    search.maxIterations = 4;
    const change = progress.prepare(draft);
    records.push(change.record);
    progress.publish(change);
  });
  assert.deepEqual(await run.result, { total: 2348 });
  assert.deepEqual(order.slice(-16), [
    'repair',
    'repair',
    'recheck',
    'retry',
    'resolve',
    'check',
    'measure',
    'repair',
    'recheck',
    'repair',
    'recheck',
    'retry',
    'resolve',
    'check',
    'measure',
    'search',
  ]);
  assert.deepEqual(
    await execute(policy, () => assert.fail(), run.checkpoint(), records)
      .result,
    { total: 2348 },
  );
});

test('whole state views hide fields on rollback and restore their latest value on reactivation', async () => {
  const policy = definition([
    increment('a', 1),
    increment('b', 2),
    increment('c', 4),
    increment('d', 8),
  ]);
  let original: JsonObject, extended: JsonObject;
  const records: JsonObject[] = [];
  const run = execute(policy, (key, progress) => {
    if (!key.endsWith('/@step-completed')) return;
    const id = key.split('/')[1];
    if (id === 'd') return;
    let draft: JsonObject;
    if (id === 'a') {
      original = progress.body;
      draft = progress.draft();
      object(object(draft.state_schema).properties).extra = { type: 'integer' };
      object(draft.state).extra = 0;
      object(list(draft).find((step) => step.id === 'b')!.state).extra =
        '${{ state.extra + 1 }}';
      assert.throws(
        () => progress.prepare({ ...draft, state: { total: 9, extra: 0 } }),
        /replace state/,
      );
    } else {
      if (id === 'b') extended = progress.body;
      draft = progress.draft(id === 'b' ? original : extended);
    }
    const change = progress.prepare(draft, id !== 'a');
    if (id === 'b') assert.deepEqual(change.state, { total: 3 });
    if (id === 'c') assert.deepEqual(change.state, { total: 7, extra: 1 });
    records.push(change.record);
    progress.publish(change);
  });
  assert.deepEqual(await run.result, { total: 15, extra: 1 });
  assert.deepEqual(
    await execute(policy, () => assert.fail(), run.checkpoint(), records)
      .result,
    { total: 15, extra: 1 },
  );
});

test('a completed root accepts only a compatible output and never opens another step', async () => {
  const run = execute(definition([increment('a', 1)]), (key, progress) => {
    if (key !== 'policy-completed') return;
    const draft = progress.draft();
    assert.throws(
      () =>
        progress.prepare({
          ...draft,
          steps: [...list(draft), increment('later', 1)],
        }),
      /already completed/,
    );
    assert.throws(() => progress.prepare({ ...draft, output: 1 }), /output/);
    progress.publish(
      progress.prepare({ ...draft, output: { changed: '${{ state.total }}' } }),
    );
  });
  assert.deepEqual(await run.result, { changed: 1 });
});

test('before-step edits use the original serial foreach entries and the new body for subsequent items', async () => {
  const policy = definition([
    {
      id: 'batch',
      type: 'foreach',
      foreach: [1, 2],
      key: '${{ item }}',
      as: 'item',
      steps: [increment('work', 1)],
      output: '${{ state.total }}',
    },
  ]);
  let visits = 0;
  const records: JsonObject[] = [];
  const run = execute(policy, (key, progress) => {
    if (!key.endsWith('work/@step-starting') || ++visits !== 1) return;
    const draft = progress.draft();
    const batch = list(draft)[0]!;
    batch.foreach = [9, 9, 9];
    batch.steps = [
      list(batch)[0]!,
      {
        id: 'work',
        type: 'state',
        state: { total: '${{ state.total + item }}' },
      },
    ];
    const change = progress.prepare(draft);
    records.push(change.record);
    progress.publish(change);
  });
  assert.deepEqual(await run.result, { total: 3 });
  assert.equal(visits, 2);
  assert.deepEqual(
    await execute(policy, () => assert.fail(), run.checkpoint(), records)
      .result,
    { total: 3 },
  );
});
