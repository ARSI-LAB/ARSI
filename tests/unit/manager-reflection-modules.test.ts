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
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  reflectionContract,
  parseFileTree,
  type JsonObject,
} from '../../src/contracts/index.js';
import { string, object } from '../../src/shared/json.js';
import { projectSessions } from '../../src/runtime/evolution/session-history.js';
import { managerFixture } from '../helpers/manager-fixture.js';

function bindings(id: string) {
  return `import {defineBindings,definePlugin} from 'arsi/policy';
 let calls=0;
 export default defineBindings({evaluator:definePlugin({id:'${id}',async execute(_input,ctx){
   ctx.state.samples=Number(ctx.state.samples??0)+1;
   return {samples:ctx.state.samples,version:ctx.config.version,calls:++calls};
 }})})`;
}
const program = `import {definePolicy} from 'arsi/policy';
export default definePolicy({id:'test.policy',state:{history:[] as unknown[]},async run(ctx){
 while(ctx.state.history.length<4){
  await ctx.session.run('test',async()=>{
    const result=await ctx.invoke(ctx.state.history.length?'evaluator':'driver',{});
    ctx.state.history.push(result);
  });
 }
 return {history:ctx.state.history};
}})`;

test('Reflection adds, modifies, replaces and retires an ordinary evaluator during one unfinished experiment', async (t) => {
  let run = 0;
  const diagnostics: string[] = [];
  const f = await managerFixture(async () => ({ initial: true }), {
    reflection: { configFile: './reflection.yaml' },
    budget: { operations: 60 },
    plugins: [
      {
        id: 'reflection.replace',
        contract: reflectionContract,
        configSchema: { type: 'object' },
        async create() {
          return {
            async execute(raw, ctx) {
              const version = ++run;
              const original = parseFileTree(
                await ctx.artifacts.readJson(string(object(raw).resourceRef)),
              );
              const files = original.files.filter(
                (f) => f.path !== 'bindings.ts' && f.path !== 'config.json',
              );
              if (version < 4)
                files.push({
                  path: 'bindings.ts',
                  base64: Buffer.from(
                    bindings(version < 3 ? 'one' : 'two'),
                  ).toString('base64'),
                  mode: 420,
                });
              files.push({
                path: 'config.json',
                mode: 420,
                base64: Buffer.from(
                  JSON.stringify({
                    policy: {},
                    bindings:
                      version < 4
                        ? {
                            evaluator: {
                              plugin: version < 3 ? 'local.one' : 'local.two',
                              config: { version },
                            },
                          }
                        : {},
                  }),
                ).toString('base64'),
              });
              const draft = { ...original, files };
              for (const name of ['checkStrategy', 'submitStrategy']) {
                const { result } =
                  await ctx.validateResourceEdit!.development!.run(
                    name,
                    {},
                    draft,
                    ctx.signal,
                  );
                if (result.ok !== true)
                  diagnostics.push(JSON.stringify(result));
              }
              if (version === 1)
                throw new Error('Agent failed after submission');
              return {
                status: 'edited',
                reason: 'submitted',
              };
            },
            async dispose() {},
          };
        },
      },
    ],
  });
  t.after(f.dispose);
  const dir = f.manager.rootDirectory;
  await writeFile(
    join(dir, 'bindings.ts'),
    "export default {driver:'test.driver'};",
  );
  await writeFile(join(dir, 'policy.ts'), program);
  await writeFile(
    join(dir, 'reflection.yaml'),
    'implementation: {ref: reflection.replace}\ntrigger: {every: 1}\n',
  );
  const result = await f.run().catch((error) => {
    throw new Error(JSON.stringify(diagnostics), { cause: error });
  });
  assert.deepEqual(diagnostics, []);
  assert.equal(run, 4);
  assert.deepEqual(result.output, {
    history: [
      { initial: true },
      { samples: 1, version: 1, calls: 1 },
      { samples: 2, version: 2, calls: 1 },
      { samples: 1, version: 3, calls: 1 },
    ],
  });
  const facts = f.manager.records('test');
  const calls = (await facts.list('calls')).filter(
    (c) => c.bindingId === 'evaluator',
  );
  assert.equal(new Set(calls.map((c) => c.policyRevisionRef)).size, 3);
  const runs = await facts.list('evolution-runs');
  assert.deepEqual(
    runs.map((r) => r.status),
    Array(4).fill('submitted'),
  );
  for (const review of runs) {
    assert.equal(object(review.input).draftId, review.evolutionId);
    assert.equal(object(review.input).parentRevision, review.parentRef);
  }
  const failed = (await facts.list('calls')).find(
    (c) => c.bindingId === '_reflection' && c.status === 'failed',
  );
  assert.match(String(failed?.error), /Agent failed after submission/);
  const reviews = await f.manager.observations.evolution('test', 'revisions');
  assert.deepEqual(
    reviews.map((r) => r.status),
    Array(4).fill('activated'),
  );
  assert.equal(
    reviews.find((r) => r.callId === failed?.callId)?.strategyVersion,
    calls[0]!.policyRevisionRef,
  );
  const report = await f.manager.observations.adaptive('test');
  const versions = report.revisions as JsonObject[];
  for (const call of calls) {
    const record = versions.find(
      (row) => row.strategyVersion === call.policyRevisionRef,
    );
    const executions = record?.executions as JsonObject[];
    assert.equal(executions.length, 1);
    assert.equal(executions[0]?.callId, call.callId);
    assert.equal(executions[0]?.revisionRef, call.policyRevisionRef);
    assert.equal(executions[0]?.delivered, true);
  }
  const sessions = await projectSessions(f.manager.directory, 'test', facts);
  const decisions = [...sessions.values()].flatMap((session) =>
    [...session.entries.values()].filter(
      (entry) => entry.ref.type === 'revision',
    ),
  );
  assert.equal(decisions.length, 4);
  assert.deepEqual(
    new Set(decisions.map((entry) => entry.ref.revisionRef)),
    new Set(reviews.map((review) => review.strategyVersion)),
  );
  const active = object((await facts.read('checkpoints', 'test')).active);
  assert.deepEqual(active.bindings, {});
  assert.deepEqual(
    versions.find((row) => row.strategyVersion === active.revision)?.executions,
    [],
  );
  const target = join(dir, 'exported');
  await f.manager.exportStrategy('test', target);
  await assert.rejects(readFile(join(target, 'bindings.ts')), {
    code: 'ENOENT',
  });
  const revisions = await f.manager.snapshots('reflection').list('test');
  assert.equal(revisions.length, 5);
  assert.equal(revisions.filter((r) => r.active).length, 1);
  assert.equal(revisions.find((r) => r.active)?.revisionID, active.revision);
  assert.equal(
    revisions.some((r) => r.pending),
    false,
  );
  const historical = join(dir, 'historical');
  await f.manager.exportStrategy(
    'test',
    historical,
    string(calls[0]!.policyRevisionRef),
  );
  assert.equal(
    await readFile(join(historical, 'bindings.ts'), 'utf8'),
    bindings('one'),
  );
  assert.deepEqual(
    JSON.parse(await readFile(join(historical, 'config.json'), 'utf8'))
      .bindings,
    {
      evaluator: { plugin: 'local.one', config: { version: 1 } },
    },
  );
  const initial = join(dir, 'initial');
  await f.manager.exportStrategy(
    'test',
    initial,
    string(revisions.find((r) => r.initial)?.revisionID),
  );
  assert.equal(
    await readFile(join(initial, 'bindings.ts'), 'utf8'),
    "export default {driver:'test.driver'};",
  );
  const missing = join(dir, 'missing');
  await assert.rejects(
    f.manager.exportStrategy('test', missing, 'unknown'),
    /Unknown Strategy revision/,
  );
  await assert.rejects(readFile(missing), { code: 'ENOENT' });
});

test('missing injected handles reject a Strategy before any business call', async (t) => {
  let calls = 0;
  const f = await managerFixture(async () => {
    calls++;
    return {};
  });
  t.after(f.dispose);
  await writeFile(
    join(f.manager.rootDirectory, 'bindings.ts'),
    `import {definePlugin} from 'arsi/policy';
 export default {worker:definePlugin({inject:['missing'],async execute(){return {}}})}`,
  );
  await assert.rejects(f.run(), /worker injects undeclared dependency missing/);
  assert.equal(calls, 0);
});
