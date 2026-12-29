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
import { memoryFixture } from '../helpers/memory-runtime.js';
import { submit } from '../helpers/memory-agent.js';

for (const count of [3, 4])
  test(
    'Dreaming checks every two finished Sessions and only the remainder at completion (' +
      count +
      ')',
    async (t) => {
      const totals: number[] = [];
      let work = 0;
      const f = await memoryFixture(
        t,
        async () => ({ work: ++work }),
        async (_input, ctx) => {
          totals.push(work);
          return submit(ctx, { tasks: [], findings: [] });
        },
        { trigger: { on: 'session-completed', every: 2 } },
        count,
        `
  for(let i=0;i<${count};i++){
   await ctx.session.run('search',async()=>{
    await ctx.step('sample',()=>ctx.invoke('driver',{}));
    await ctx.checkpoint();
    await ctx.yield();
   });
  }
  return {count:${count}};
 `,
      );
      const result = await f.run();
      const runs = await f.manager.records('test').list('evolution-runs');
      assert.deepEqual(result.output, { count });
      assert.deepEqual(
        totals,
        [2, count],
        JSON.stringify(runs.map((r) => [r.status, r.reason, r.triggerCount])),
      );
      assert.equal(runs.filter((r) => r.status === 'no-change').length, 2);
    },
  );
