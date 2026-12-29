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
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  reflectionContract,
  parseFileTree,
  type JsonObject,
} from '../../src/contracts/index.js';
import { object, string } from '../../src/shared/json.js';
import { managerFixture } from '../helpers/manager-fixture.js';
import { StrategyHead } from '../../src/runtime/policy/strategy-head.js';

const program = `import {definePolicy} from 'arsi/policy';
import {initial} from './plugins/shared.js';
export default definePolicy({id:'test.policy',require:{driver:'contract.test-driver'},state:{score:initial},
 async run(ctx){
   await ctx.session.run('first',async()=>{
     await ctx.invoke('driver',{});
     ctx.state.score++;
   });
   return {score:ctx.state.score};
 }
})`;
const plugin = `import {definePlugin,defineBindings} from 'arsi/policy';
 export default defineBindings({newWorker:definePlugin({id:'extra',async execute(){return {}}})})`;

for (const scenario of [
  'shared import',
  'new plugin',
  'business config',
  'unchecked',
  'migration failure',
  'empty window',
]) {
  test('Reflection preserves the active Strategy on ' + scenario, async (t) => {
    const results: JsonObject[] = [];
    const file =
      scenario === 'new plugin'
        ? 'bindings.ts'
        : scenario === 'shared import'
          ? 'plugins/shared.ts'
          : scenario === 'business config'
            ? 'config.json'
            : 'policy.ts';
    const content =
      scenario === 'new plugin'
        ? plugin
        : scenario === 'shared import'
          ? 'export const initial=10'
          : scenario === 'business config'
            ? JSON.stringify({
                policy: {},
                bindings: {
                  driver: { plugin: 'test.driver', config: { extra: true } },
                },
              })
            : program.replace(
                'async run(ctx)',
                "migrateState(){throw new Error('incompatible state')}, async run(ctx)",
              );
    const f = await managerFixture(async () => ({ observation: 1 }), {
      reflection: { configFile: './reflection.yaml' },
      plugins: [
        {
          id: 'reflection.fixture',
          contract: reflectionContract,
          configSchema: { type: 'object' },
          async create() {
            return {
              async execute(raw, ctx) {
                const controls = ctx.validateResourceEdit!.development!;
                const original = parseFileTree(
                  await ctx.artifacts.readJson(string(object(raw).resourceRef)),
                );
                const tree = {
                  ...original,
                  files: original.files.filter((f) => f.path !== file),
                };
                tree.files.push({
                  path: file,
                  mode: 420,
                  base64: Buffer.from(content).toString('base64'),
                });
                if (scenario === 'new plugin') {
                  const config = tree.files.find(
                    (file) => file.path === 'config.json',
                  )!;
                  config.base64 = Buffer.from(
                    JSON.stringify({
                      policy: {},
                      bindings: {
                        driver: { plugin: 'test.driver', config: {} },
                        newWorker: { plugin: 'local.extra', config: {} },
                      },
                    }),
                  ).toString('base64');
                }
                if (scenario === 'unchecked') {
                  const bad = structuredClone(tree);
                  bad.files.at(-1)!.base64 = Buffer.from(
                    'const bad:number="string"',
                  ).toString('base64');
                  results.push(
                    (await controls.run('checkStrategy', {}, bad, ctx.signal))
                      .result,
                  );
                }
                results.push(
                  (await controls.run('checkStrategy', {}, tree, ctx.signal))
                    .result,
                );
                if (scenario === 'migration failure')
                  results.push(
                    (await controls.run('submitStrategy', {}, tree, ctx.signal))
                      .result,
                  );
                return {
                  status: 'edited',
                  reason: 'complete',
                };
              },
              async dispose() {},
            };
          },
        },
      ],
    });
    t.after(f.dispose);
    const root = f.manager.rootDirectory;
    await mkdir(join(root, 'plugins'));
    await writeFile(
      join(root, 'plugins', 'shared.ts'),
      'export const initial=1;',
    );
    await writeFile(join(root, 'policy.ts'), program);
    await writeFile(
      join(root, 'reflection.yaml'),
      JSON.stringify({
        implementation: { ref: 'reflection.fixture' },
        trigger: { every: 1 },
        ...(scenario === 'empty window'
          ? { evidence: { excludeBindings: ['driver'] } }
          : {}),
      }),
    );
    const result = await f.run();
    assert.deepEqual(result.output, { score: 2 });
    const facts = f.manager.records('test');
    const [run] = await facts.list('evolution-runs');
    const head = await StrategyHead.open(facts, 'test');
    assert.equal(head.previous, undefined);
    assert.equal(head.pending, undefined);
    const detail = JSON.stringify({ results, run });
    if (scenario === 'empty window') {
      assert.equal(run?.status, 'skipped', detail);
      assert.deepEqual(results, []);
    } else if (scenario === 'migration failure') {
      assert.deepEqual(
        results.map((r) => r.ok),
        [true, true],
        detail,
      );
      assert.equal(object(head.status.decision).status, 'rejected');
      assert.match(
        String(object(head.status.decision).reason),
        /incompatible state/,
      );
    } else {
      assert.equal(run?.status, 'no-change', detail);
      assert.match(String(run.reason), /No explicit submitStrategy/);
      assert.equal(results[0]?.ok, scenario !== 'unchecked', detail);
      if (scenario === 'unchecked') {
        assert.match(String(results[0]!.error), /TS2322/);
        assert.equal(results[1]?.ok, true, detail);
      }
    }
  });
}
