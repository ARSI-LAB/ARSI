import test from 'node:test';
import assert from 'node:assert/strict';
import { processRuntime, trustFixture } from '../helpers/adaptive-trust.js';
for (const [name, trust, minimumIsolation] of [
  ['I01', 'untrusted', ['separateProcess']],
  ['I02', 'cooperative', ['unknownGuarantee']],
] as const)
  test(
    name + ' rejects insufficient isolation before initialization',
    async (t) => {
      let starts = 0;
      const f = await trustFixture(
        {
          pluginRuntime: {
            ...processRuntime(),
            execution: { trust, minimumIsolation: [...minimumIsolation] },
          },
        },
        () => {
          starts++;
        },
      );
      t.after(f.dispose);
      await assert.rejects(f.run(), /minimumIsolation|insufficient isolation/);
      assert.equal(starts, 0);
    },
  );
import { policies, policyFixture } from '../helpers/adaptive-trust.js';
import { buildPlugin } from '../../src/runtime/services/plugin-execution/build.js';
import { pluginExecutor } from '../../src/runtime/services/plugin-execution/executor.js';
import {
  processIsolation,
  requireIsolation,
} from '../../src/runtime/services/plugin-execution/isolation.js';
for (const policy of policies) {
  test(
    policy +
      ' I01 I02 experiment entry refuses unsupported isolation before grading',
    async (t) => {
      for (const [trust, minimumIsolation] of [
        ['untrusted', []],
        ['cooperative', ['neverProvided']],
      ] as const) {
        const f = await policyFixture(t, policy, {
          patch: {
            pluginRuntime: {
              ...processRuntime(),
              execution: { trust, minimumIsolation: [...minimumIsolation] },
            },
          },
        });
        await assert.rejects(
          f.run(),
          /minimumIsolation|insufficient isolation/,
        );
        assert.equal(f.entered(), 0);
        assert.deepEqual(f.calls, []);
      }
    },
  );
  test(
    policy +
      ' E01 I03 I04 an admitted helper executes with a distinct process and no privileged services',
    async (t) => {
      const signal = AbortSignal.timeout(30000);
      const execution = {
        trust: 'cooperative' as const,
        minimumIsolation: ['separateProcess'],
      };
      const artifact = await buildPlugin(
        {
          execution,
          files: {
            'index.ts':
              "export default {id:'worker',configSchema:true,capabilities:{services:[],bindings:{}},contract:{id:'aux',input_schema:true,output_schema:true},async create(){return {async execute(){return {id:process.pid,secret:process.env.MODEL_API_KEY??null}},async dispose(){}}}}",
          },
        },
        signal,
      );
      for (const backend of ['portable-first', 'portable-next'])
        requireIsolation(execution, { ...processIsolation(), backend });
      const scope = {
        binding: 'helper',
        experimentId: policy,
        config: {},
        execution,
        timeoutMs: 10000,
      };
      await assert.rejects(
        pluginExecutor.prepare(
          artifact,
          {
            ...scope,
            execution: { ...execution, minimumIsolation: ['filesystem'] },
          },
          signal,
        ),
        /minimumIsolation|insufficient isolation/,
      );
      const f = await policyFixture(t, policy, {
        probe: async () => {
          const worker = await pluginExecutor.prepare(artifact, scope, signal);
          try {
            assert.notEqual(worker.pid, process.pid);
            assert.deepEqual(
              await worker.execute({ id: 'helper-call', signal, input: null }),
              { id: worker.pid, secret: null },
            );
          } finally {
            await worker.dispose();
          }
        },
      });
      await f.run();
      assert.equal(f.entered(), 1);
    },
  );
}
