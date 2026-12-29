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
import { reflectionContract } from '../../src/contracts/plugin-types/reflection.js';
import { parseFileTree } from '../../src/contracts/models/file-tree.js';
import { object, string } from '../../src/shared/json.js';
import { managerFixture } from '../helpers/manager-fixture.js';

const source = `import {definePolicy} from 'arsi/policy';
export default definePolicy({
 id:'test.policy',require:{driver:'contract.test-driver'},state:{i:0,best:'C1'},
 async run(ctx){
 await ctx.session.run('sample',async()=>{
   while(ctx.state.i<5){
     const result=await ctx.invoke('driver',{});
     ctx.state.best=String(result.best);
     if(++ctx.state.i===4)await ctx.checkpoint('mid-session');
   }
 });
 return {old:true}
 }
})`;
const replacement = `import {definePolicy} from 'arsi/policy';
export default definePolicy({
 id:'test.policy',state:{i:0,best:''},
 migrateState(previous){return {i:Number(previous.i),best:String(previous.best)}},
 async run(ctx){
   const next=await ctx.invoke('trial',{parent:ctx.state.best});
   return {index:ctx.state.i+1,used:next.selected};
 }
})`;
const plugin = `import {definePlugin,defineBindings} from 'arsi/policy';
export default defineBindings({trial:definePlugin({
 id:'trial',
 async execute(input: {parent:string}) {return {selected:input.parent+'-R1'};}
})})`;

test('Reflection submits after four trials, hands off after five and consumes the latest selection in trial six', async (t) => {
  let work = 0;
  const checks: string[] = [];
  const f = await managerFixture(
    async () => ({ best: ++work === 5 ? 'C7' : 'C1' }),
    {
      reflection: { configFile: './reflection.yaml' },
      plugins: [
        {
          id: 'test.reflect',
          contract: reflectionContract,
          configSchema: { type: 'object' },
          async create() {
            return {
              async execute(input, ctx) {
                const tools = ctx.validateResourceEdit?.development;
                assert.ok(tools);
                const original = parseFileTree(
                  await ctx.artifacts.readJson(
                    string(object(input).resourceRef),
                  ),
                );
                const tree = {
                  ...original,
                  files: original.files.filter(
                    (file) => !['policy.ts', 'config.json'].includes(file.path),
                  ),
                };
                for (const [path, text] of [
                  ['policy.ts', replacement],
                  ['bindings.ts', plugin],
                  [
                    'config.json',
                    JSON.stringify({
                      policy: {},
                      bindings: {
                        trial: { plugin: 'local.trial', config: {} },
                      },
                    }),
                  ],
                ] as const)
                  tree.files.push({
                    path,
                    mode: 420,
                    base64: Buffer.from(text).toString('base64'),
                  });
                const run = async (name: string) => {
                  const { result } = await tools.run(
                    name,
                    {},
                    tree,
                    ctx.signal,
                  );
                  checks.push(
                    name + ':' + String(result.ok) + (result.error ?? ''),
                  );
                  return result;
                };
                assert.equal((await run('submitStrategy')).ok, false);
                const check = await run('checkStrategy');
                assert.equal(check.ok, true, JSON.stringify(check));
                tree.files[0]!.mode ^= 64;
                assert.equal((await run('submitStrategy')).ok, false);
                tree.files[0]!.mode ^= 64;
                assert.equal((await run('submitStrategy')).ok, true);
                return {
                  status: 'no-change',
                  proposal: null,
                  reason: 'submitted using tool',
                };
              },
              async dispose() {},
            };
          },
        },
      ],
    },
  );
  t.after(f.dispose);
  const directory = f.manager.rootDirectory;
  await writeFile(join(directory, 'policy.ts'), source);
  await writeFile(
    join(directory, 'reflection.yaml'),
    'trigger: {on: coordination, every: 1}\nimplementation: {ref: test.reflect}\n',
  );
  const record = await f.run();
  const facts = f.manager.records('test');
  const runs = await facts.list('evolution-runs');
  assert.deepEqual(
    record.output,
    { index: 6, used: 'C7-R1' },
    JSON.stringify({ checks, runs, strategy: record.strategy }),
  );
  assert.equal(work, 5);
  const receipts = await facts.list('calls');
  const after = receipts.find((row) => row.bindingId === 'trial')!;
  assert.equal(object(after.input).parent, 'C7');
  assert.equal(object(after.output).selected, 'C7-R1');
  const before = receipts.filter((row) => row.bindingId === 'driver');
  assert.equal(before.length, 5);
  assert.ok(
    before.every((row) => row.policyRevisionRef !== after.policyRevisionRef),
  );
  const head = await facts.read('checkpoints', 'test');
  assert.equal(object(head.active).revision, after.policyRevisionRef);
  assert.equal(object(object(head.previous).state).best, 'C7');
  assert.equal(head.pending, null);
  assert.equal(await readFile(join(directory, 'policy.ts'), 'utf8'), source);
});
