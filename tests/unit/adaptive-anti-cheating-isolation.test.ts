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
import { processRuntime, trustFixture } from '../helpers/adaptive-trust.js';
for (const [name, trust, minimumIsolation] of [
  ['I01', 'untrusted', []],
  ['I01', 'cooperative', ['separateProcess']],
  ['I02', 'cooperative', ['unknownGuarantee']],
] as const)
  test(
    name +
      ' rejects insufficient isolation before initialization for ' +
      trust +
      ' ' +
      minimumIsolation.join(','),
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
        ['cooperative', ['separateProcess']],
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
      ' E01 I03 I04 an admitted helper runs in the Runtime process without host services',
    async (t) => {
      const signal = AbortSignal.timeout(30000);
      const execution = {
        trust: 'cooperative' as const,
        minimumIsolation: [],
      };
      const artifact = await buildPlugin(
        {
          execution,
          files: {
            'index.ts':
              "import type {OperationDefinition} from 'arsi/contracts'; export default {id:'worker',configSchema:true,capabilities:{services:[],bindings:{}},contract:{id:'aux',input_schema:true,output_schema:true},async create(){return {async execute(input,ctx){return {id:process.pid,facts:!!ctx.facts}},async dispose(){}}}} satisfies OperationDefinition;",
          },
        },
        signal,
      );
      assert.equal(artifact.isolation.backend, 'in-process');
      assert.deepEqual(artifact.isolation.effective, []);
      assert.deepEqual(artifact.isolation.supported, []);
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
            assert.equal(worker.pid, process.pid);
            assert.deepEqual(
              await worker.execute({ id: 'helper-call', signal, input: null }),
              { id: process.pid, facts: false },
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
