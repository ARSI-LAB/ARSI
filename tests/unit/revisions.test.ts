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
import { writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { StrategyHead } from '../../src/runtime/policy/strategy-head.js';
import { digest, object } from '../../src/shared/json.js';
import { withSavedExperiment } from '../../src/runtime/manager/saved-experiment.js';
import { managerFixture } from '../helpers/manager-fixture.js';

test('manual Strategy replacement validates and migrates the last checkpoint, supersedes Pending and preserves expenditure', async (t) => {
  let count = 0;
  const f = await managerFixture(async () => ({ value: ++count }));
  t.after(f.dispose);
  const { manager } = f,
    dir = manager.rootDirectory;
  const facts = manager.records('test');
  const common = `import {definePolicy} from 'arsi/policy';
 export default definePolicy({id:'test.policy',require:{driver:'contract.test-driver'},`;
  await writeFile(
    join(dir, 'policy.ts'),
    common +
      `state:{saved:0},async run(ctx){
 ctx.state.saved=Number((await ctx.invoke('driver',{})).value);await ctx.checkpoint();throw new Error('replace me')
 }})`,
  );
  await assert.rejects(f.run(), /replace me/);
  const head = await StrategyHead.open(facts, 'test');
  const base = head.active!;
  await head.submit({
    id: 'proposal',
    parent: base.revision,
    revision: 'unused',
    sourceRef: 'never-read',
  });
  const target = join(dir, 'replacement');
  await manager.exportStrategy('test', target);
  const resume = () =>
    manager.run(join(dir, 'recipe.yaml'), {
      id: 'test',
      resume: true,
      replaceStrategy: target,
    });
  await writeFile(
    join(target, 'policy.ts'),
    common +
      `state:{saved:0},migrateState(){throw new Error('incompatible')},async run(){return {}}})`,
  );
  await assert.rejects(resume(), /incompatible/);
  assert.equal(
    (await StrategyHead.open(facts, 'test')).pending?.id,
    'proposal',
  );
  await writeFile(
    join(target, 'policy.ts'),
    common +
      `state:{score:0},migrateState(old){return {score:Number(old.saved)+10}},async run(ctx){
 return {score:ctx.state.score,after:(await ctx.invoke('driver',{})).value}
 }})`,
  );
  const result = await resume();
  assert.deepEqual(result.output, { score: 11, after: 2 });
  assert.equal(object(result.usage).operations, 3);
  await assert.rejects(resume(), /unfinished experiment/);
  const next = await StrategyHead.open(facts, 'test');
  assert.equal(next.pending, undefined);
  assert.notEqual(next.active?.revision, base.revision);
  assert.deepEqual(next.previous, base);
  assert.deepEqual(next.active?.state, { score: 11 });
  await next.rollback();
  assert.deepEqual((await StrategyHead.open(facts, 'test')).active, base);
  assert.equal((await facts.read('budgets', 'test')).operations, 3);
});

for (const kind of ['yaml', 'typescript'])
  test(
    'saved ' +
      kind +
      ' Policy records stay readable without sources but cannot be resumed or used for backfill',
    async (t) => {
      const f = await managerFixture(async () => ({ score: 42 }));
      t.after(f.dispose);
      const { manager } = f,
        dir = manager.rootDirectory;
      const facts = manager.records('test');
      const original = await f.run();
      const legacy = {
        schemaVersion: 'rsi.definition-lock/v3',
        recipe: original.recipe,
        policy: {
          kind,
          sourcePath: join(dir, kind === 'yaml' ? 'policy.yaml' : 'policy.ts'),
        },
      };
      await facts.write('definitions', 'test', {
        ...legacy,
        digest: digest(legacy),
      });
      await rm(join(dir, 'policy.ts'));
      const before = await facts.read('experiments', 'test');
      const saved = await manager.get('test', { checkpoint: true });
      assert.deepEqual(saved.output, { score: 42 });
      assert.deepEqual(saved.usage, original.usage);
      assert.ok(
        (await facts.list('calls')).some((call) => call.bindingId === 'driver'),
      );
      await assert.rejects(
        manager.run(join(dir, 'recipe.yaml'), { id: 'test', resume: true }),
        /Unsupported experiment definition lock/,
      );
      const controller = new AbortController();
      await assert.rejects(
        withSavedExperiment(
          manager,
          'test',
          controller,
          controller.signal,
          async () => assert.fail('legacy execution'),
        ),
        /Unsupported experiment definition lock/,
      );
      assert.deepEqual(await facts.read('experiments', 'test'), before);
    },
  );

test('the committed Session wins over an interrupted attempt projection on restart', async (t) => {
  const f = await managerFixture(async () => ({}), {
    policy: {
      body: `
   if(!ctx.state.done){
    await ctx.session.run('same name',async()=>{ctx.state.done=true;});
    throw new Error('interrupted');
   }
   return {done:true};
 `,
    },
  });
  t.after(f.dispose);
  await assert.rejects(f.run(), /interrupted/);
  const facts = f.manager.records('test');
  const [row] = await facts.list('strategy-attempts');
  await facts.write('strategy-attempts', String(row!.attempt), {
    ...row,
    status: 'running',
  });
  await facts.write('strategy-attempts', 'orphan', {
    ...row,
    id: 'uncommitted',
    attempt: 'orphan',
    status: 'running',
  });
  await f.manager.run(join(f.manager.rootDirectory, 'recipe.yaml'), {
    id: 'test',
    resume: true,
  });
  assert.equal(
    (await facts.read('strategy-attempts', String(row!.attempt))).status,
    'completed',
  );
  assert.equal(
    (await facts.read('strategy-attempts', 'orphan')).status,
    'interrupted',
  );
  assert.equal((await StrategyHead.open(facts, 'test')).active?.completed, 1);
});
