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

import { policies, policyFixture } from '../helpers/adaptive-trust.js';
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
