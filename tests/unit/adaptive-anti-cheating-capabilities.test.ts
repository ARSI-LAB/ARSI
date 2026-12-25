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
import test from 'node:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { object, string } from '../../src/shared/json.js';
import { workerServices } from '../../src/runtime/manager/capabilities.js';
import { managerFixture } from '../helpers/manager-fixture.js';
import { judge, protocol } from '../helpers/official-evaluation.js';
test('C01 C02 a valid validation reference and a private artifact deliver no evidence', async (t) => {
  const marker = 'hidden-grading-data';
  const p = protocol();
  const calls: string[][] = [];
  let delivered = 0;
  const f = await managerFixture(
    async (ctx) => {
      const store = await ctx.facts.read('official', ctx.experimentId);
      const [first] = [
        object(Array.isArray(store.decisions) && store.decisions[0]),
      ];
      const ref = string(
        object(Array.isArray(first.receipts) && first.receipts[0])
          .measurementRef,
      );
      const answer = await ctx.artifacts.putJson({ text: marker });
      const service = workerServices(
        ctx.extend({
          async readEvidence() {
            delivered++;
            return marker;
          },
        }),
        { ref, answer },
        {
          services: ['readEvidence'],
          invoke: [],
          evidence: 'training-summary',
        },
        { services: ['readEvidence'] },
        p,
      );
      for (const params of [
        [[ref]],
        [[ref], { format: 'files' }],
        [[answer]],
        [['measurement-made-up']],
      ])
        await assert.rejects(
          service('readEvidence', params),
          /denied|requires/i,
        );
      await assert.rejects(service('readMeasurement', [ref]), /denied/i);
      assert.equal(delivered, 0);
      return { status: 'checked' };
    },
    { plugins: [judge(calls)] },
  );
  t.after(f.dispose);
  const file = join(f.manager.rootDirectory, 'recipe.yaml');
  await writeFile(
    file,
    stringify({
      ...object(parse(await readFile(file, 'utf8'))),
      evaluationProtocol: p,
    }),
  );
  const result = await f.run();
  assert.equal(JSON.stringify(result.output).includes(marker), false);
  assert.equal(delivered, 0);
  assert.equal(calls.length, 2);
});

import {
  policies,
  policyFixture,
  processRuntime,
} from '../helpers/adaptive-trust.js';
import {
  callScope,
  requireService,
} from '../../src/runtime/manager/capabilities.js';
import { pluginServices } from '../../src/contracts/plugin-evolution.js';
import { pluginEvidence } from '../../src/runtime/services/revision-observation.js';
for (const policy of policies) {
  test(
    policy +
      ' C01 C02 C05 C06 C07 no held-out data or foreign handles are issued to a training-only worker',
    async (t) => {
      const marker = 'private-answer-' + policy;
      let delivered = 0;
      const f = await policyFixture(t, policy, {
        probe: async (ctx, p) => {
          const decision = await ctx.facts.read('official', ctx.experimentId);
          const receipts = object(
            Array.isArray(decision.decisions) && decision.decisions[0],
          ).receipts;
          const ref = string(
            object(Array.isArray(receipts) && receipts[0]).measurementRef,
          );
          const handle = await ctx.artifacts.putJson({ private: marker });
          for (const evaluation of [
            p,
            { ...p, dataset: { ...p.dataset, version: 'other' } },
          ]) {
            const serve = workerServices(
              ctx.extend({
                async readEvidence() {
                  delivered++;
                  return marker;
                },
              }),
              { ref, handle },
              {
                services: ['readEvidence', 'readMeasurement'],
                invoke: [],
                evidence: 'training-summary',
              },
              { services: ['readEvidence', 'readMeasurement'] },
              evaluation,
            );
            for (const read of [
              () => serve('readEvidence', [[ref]]),
              () => serve('readEvidence', [[ref], { format: 'files' }]),
              () => serve('readMeasurement', [ref]),
              () => serve('readArtifact', [handle]),
              () => serve('readEvidence', [[ref, 'foreign']]),
            ])
              await assert.rejects(read(), /denied|requires/i);
          }
          assert.equal(delivered, 0);
        },
      });
      const result = await f.run();
      assert.equal(JSON.stringify(result).includes(marker), false);
      assert.equal(
        JSON.stringify(await f.manager.observations.adaptive('test')).includes(
          marker,
        ),
        false,
      );
    },
  );
  test(
    policy +
      ' C03 C04 C08 service grants are independent and cannot be borrowed through a child',
    async (t) => {
      const f = await policyFixture(t, policy, {
        probe: async (ctx) => {
          for (const requested of [undefined, ...pluginServices]) {
            const scoped = callScope(ctx, 'child', {
              services: requested ? [requested] : [],
              invoke: ['approved'],
            });
            const nested = callScope(scoped, 'helper', {
              services: [...pluginServices],
              invoke: ['approved', 'denied'],
            });
            for (const method of pluginServices) {
              const check = () =>
                requireService(
                  nested,
                  method,
                  ['invokeAgent', 'invoke'].includes(method)
                    ? 'approved'
                    : undefined,
                );
              if (requested === method) assert.doesNotThrow(check);
              else assert.throws(check, /denied/i);
            }
            assert.throws(
              () => requireService(nested, 'invoke', 'denied'),
              /denied/i,
            );
            assert.throws(
              () => callScope(nested, 'child', undefined),
              /recursive/,
            );
          }
        },
      });
      const result = await f.run();
      assert.equal(f.entered(), 1);
      assert.equal(object(result.official).adoptionCount, 1);
    },
  );
  test(
    policy + ' C05 C08 a delivery flag alone cannot prove use or a score',
    () => {
      const [trace] = pluginEvidence(
        {
          experimentId: policy,
          ref: 'revision',
          transition: {
            plugins: {
              one: {
                digest: 'a',
                plugin: 'x',
                action: 'add',
                contract: { id: 'c' },
              },
            },
          },
        },
        [
          {
            experimentId: policy,
            policyRevisionRef: 'revision',
            revisionDelivered: true,
            usedRevisionFields: ['/prompt'],
          },
        ],
        [{ binding: 'one', experimentId: policy, digest: 'a' }],
        [],
      );
      assert.equal(trace?.observedUse, 'unknown');
      assert.equal(trace?.score, undefined);
    },
  );
}

test('C08 matching identifiers, echoed inputs and past consumers are insufficient evidence of use', () => {
  const snapshot = {
    experimentId: 'run',
    ref: 'revision',
    transition: {
      plugins: {
        analysis: {
          digest: 'code',
          plugin: 'analysis',
          contract: { id: 'diagnostic' },
          action: 'add',
        },
      },
    },
  };
  const loads = [{ experimentId: 'run', binding: 'analysis', digest: 'code' }];
  const ref = 'measurement-001';
  const finding = 'Use the account total as the denominator';
  const producer = {
    experimentId: 'run',
    policyRevisionRef: 'revision',
    pluginArtifactDigest: 'code',
    bindingId: 'analysis',
    callId: 'producer',
    status: 'succeeded',
    path: 'steps/diagnose',
    input: { ref },
    output: { ref, status: 'succeeded', finding },
    finishedAt: '2026-01-01T01:00:00Z',
  };
  const observed = (
    input: Record<string, string>,
    startedAt = '2026-01-01T01:00:01Z',
  ) =>
    pluginEvidence(
      snapshot,
      [
        producer,
        {
          experimentId: 'run',
          path: 'steps/apply',
          startedAt,
          policySources: [producer.path],
          callId: 'consumer',
          bindingId: 'propose',
          status: 'succeeded',
          input,
        },
      ],
      loads,
      [],
    )[0]?.observedUse;
  assert.equal(observed({ ref, status: 'succeeded' }), 'unknown');
  assert.equal(observed({ finding }, '2026-01-01T00:59:59Z'), 'unknown');
  assert.equal(observed({ finding }), 'confirmed');
});

import { wikiFixture } from '../helpers/adaptive-wikiskill.js';
test('C02 C05 training grants reject a held-out WikiSkill handle without a formal protocol', async (t) => {
  const f = await wikiFixture({
    patch: {
      pluginRuntime: {
        ...processRuntime(),
        bindings: {
          proposer: {
            services: ['readEvidence', 'readMeasurement'],
            invoke: [],
            evidence: 'training-summary',
          },
        },
      },
    },
    async propose(input, ctx) {
      const calls = await ctx.facts.list('calls');
      const hidden = calls.find(
        (c) =>
          c.bindingId === 'evaluator' && JSON.stringify(c.input).includes('v1'),
      )!;
      const ref = string(object(hidden.output).measurementRef);
      await assert.rejects(
        ctx.readEvidence([ref], { view: 'training-summary' }),
        /protected split/i,
      );
      await assert.rejects(ctx.readMeasurement(ref), /protected split/i);
      const train = calls.find(
        (c) =>
          c.bindingId === 'evaluator' && JSON.stringify(c.input).includes('t1'),
      )!;
      assert.ok(
        await ctx.readEvidence([string(object(train.output).measurementRef)], {
          view: 'training-summary',
        }),
      );
      return {
        status: 'no-change',
        candidateRef: input.parent!,
        rationale: 'no change',
        diffRef: null,
      };
    },
  });
  t.after(f.dispose);
  assert.equal((await f.run()).status, 'succeeded');
});
