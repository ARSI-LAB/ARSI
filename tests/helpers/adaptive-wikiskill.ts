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

import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { stringify } from 'yaml';
import {
  agentContract,
  proposerContract,
  agentbenchContract,
  metricSelectorContract,
  type OperationDefinition,
  type JsonObject,
} from '../../src/contracts/index.js';
import { object, string, strings } from '../../src/shared/json.js';
import { managerFixture, measurementFixture } from './manager-fixture.js';
export async function wikiFixture(options: {
  plugins?: OperationDefinition[];
  patch?: JsonObject;
}) {
  const calls: string[] = [];
  const plugin = (
    id: string,
    contract: OperationDefinition['contract'],
    execute: Awaited<ReturnType<OperationDefinition['create']>>['execute'],
  ): OperationDefinition => ({
    id,
    contract,
    configSchema: { type: 'object' },
    create: async () => ({ execute, async dispose() {} }),
  });
  const unavailable = async (): Promise<never> => {
    throw new Error('Unexpected service');
  };
  const agent = plugin('wiki.agent', agentContract, unavailable);
  const f = await managerFixture(unavailable, {
    plugins: [
      ...(options.plugins ?? []),
      agent,
      plugin('wiki.selector', metricSelectorContract, unavailable),
      plugin('wiki.proposer', proposerContract, async (raw) => {
        calls.push('propose');
        return {
          status: 'no-change',
          candidateRef: string(object(raw).parent),
          diffRef: null,
          rationale: 'unchanged',
        };
      }),
      plugin('wiki.grader', agentbenchContract, async (raw, ctx) => {
        const request = object(raw),
          id = strings(request.taskIds)[0];
        calls.push(id);
        const data = await measurementFixture(ctx);
        const items = object(
          await ctx.artifacts.readJson(string(data.itemsRef)),
        );
        if (!Array.isArray(items.items)) throw new Error('Missing test items');
        const item = object(items.items[0]);
        items.items = strings(request.taskIds).map((id) => ({
          ...item,
          id,
          subject: { ...object(item.subject), id },
        }));
        data.itemsRef = await ctx.artifacts.putJson(items);
        const measurementRef = await ctx.recordMeasurement({
          ...data,
          candidateRef: string(request.candidateRef),
        });
        return { measurementRef };
      }),
    ],
    register(registry) {
      registry.registerPolicy('policy.wikiskill', 'src/policies/wikiskill');
    },
  });
  await writeFile(
    join(f.manager.rootDirectory, 'recipe.yaml'),
    stringify({
      schemaVersion: 'rsi.recipe/v1',
      id: 'test',
      watchdog: false,
      memory: false,
      reflection: false,
      application: { plugin: 'test.application', config: {} },
      policy: {
        id: 'policy.wikiskill',
        config: {
          maxRounds: 1,
          dataset: {
            trainTaskIds: ['t1'],
            validationTaskIds: ['public-validation'],
            testTaskIds: ['public-test'],
          },
        },
      },
      bindings: {
        agent: { plugin: agent.id },
        proposer: { plugin: 'wiki.proposer' },
        evaluator: { plugin: 'wiki.grader' },
        selector: { plugin: 'wiki.selector' },
      },
      policyExecution: { trust: 'strategy' },
      ...options.patch,
    }),
  );
  return {
    ...f,
    calls,
  };
}
