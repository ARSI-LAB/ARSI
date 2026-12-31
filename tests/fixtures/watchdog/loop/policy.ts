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

import { definePolicy } from 'arsi/policy';
export default definePolicy({
  id: 'policy.watchdog-loop',
  require: { step: 'contract.watchdog-step', agent: 'contract.agent' },
  inputSchema: { type: 'object' },
  outputSchema: { type: 'object' },
  async run(ctx) {
    const work = (id: string, name: string) =>
      ctx.step(id, () => ctx.invoke('step', { name }));
    for (let i = Number(ctx.state.prepared ?? 0); i < 2; i++) {
      await ctx.session.run('prepare', async () => {
        await work('first', 'prepare');
        ctx.state.prepared = i + 1;
      });
    }
    return work('second', 'evaluate');
  },
});
