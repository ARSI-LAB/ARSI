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

import type { RuntimeContext } from '../../src/contracts/index.js';
import { MemoryTools } from '../../src/runtime/evolution/memory-tools.js';
import { MemoryHistory } from '../../src/runtime/evolution/memory-history.js';
import { SessionReader } from '../../src/runtime/evolution/session-reader.js';
import { GlobalReader } from '../../src/runtime/evolution/global-reader.js';
import type { MemoryConfig } from '../../src/runtime/evolution/schema.js';

export const fileRequest = { topicId: 'I01', evidenceId: 'E01', file: true };
export async function fixtureMemory(
  ctx: RuntimeContext,
  refs: string[] = [],
  project: 'task' | 'independent' = 'task',
  view: MemoryConfig['evidenceView'] = 'execution',
): Promise<MemoryTools> {
  const config: MemoryConfig = {
    library: 'fixture',
    digest: 'fixture',
    plugin: 'memory.experience',
    config: {},
    observe: {},
    trigger: { on: 'policy-completed', every: 1 },
    budget: {},
    consumers: [],
    evidenceView: view,
    maxMaterialBytes: 8 * 1024 * 1024,
  };
  const history = new MemoryHistory(ctx, config);
  if (refs.length)
    history.lib.write((state) => {
      state.topics = [
        {
          id: 'I01',
          topic: 'Example',
          observations: refs.map((ref, i) => ({
            id: 'F' + i,
            finding: 'Example ' + i,
            updatedAt: new Date(0).toISOString(),
            evidence: [ref],
          })),
        },
      ];
    });
  return new MemoryTools(
    await SessionReader.open(history),
    await GlobalReader.open(ctx, config),
    project,
    ctx.callId,
  );
}
