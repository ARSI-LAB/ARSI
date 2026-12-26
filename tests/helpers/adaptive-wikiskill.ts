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
import { processRuntime } from './adaptive-trust.js';
export async function wikiFixture(
  options: {
    plugins?: OperationDefinition[];
    agent?: OperationDefinition;
    reflection?: OperationDefinition;
    patch?: JsonObject;
    marker?: string;
    edit?: boolean;
    propose?: (
      input: JsonObject,
      ctx: import('../../src/contracts/index.js').RuntimeContext,
    ) => Promise<JsonObject>;
  } = {},
) {
  const calls: string[] = [];
  let validations = 0;
  const marker = options.marker ?? 'missing-order-header';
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
  const agent =
    options.agent ?? plugin('wiki.agent', agentContract, unavailable);
  const f = await managerFixture(unavailable, {
    ...(options.edit
      ? {
          instanceActions: {
            async validate() {
              validations++;
              return { action: 'validate' as const };
            },
            async commit(input, ctx) {
              const work = await ctx.workspaces.read(input.editRef);
              const tree = await ctx.artifacts.capture(work.directory);
              return {
                action: 'commit' as const,
                status: 'created' as const,
                candidateRef: await ctx.recordCandidate(
                  tree,
                  input.parentCandidateRef,
                ),
                diffRef: tree,
              };
            },
          },
        }
      : {}),
    plugins: [
      ...(options.plugins ?? []),
      agent,
      plugin('wiki.selector', metricSelectorContract, unavailable),
      plugin('wiki.proposer', proposerContract, async (raw, ctx) => {
        if (options.propose) return options.propose(object(raw), ctx);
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
          ...(options.edit
            ? {
                metrics: {
                  ...object(data.metrics),
                  ['failure-' + marker]: object(data.metrics).score!,
                },
              }
            : {}),
          candidateRef: string(request.candidateRef),
          diagnosticsRef:
            id === 't1'
              ? await ctx.artifacts.putJson({ failure: marker })
              : null,
        });
        return { measurementRef };
      }),
      ...(options.reflection ? [options.reflection] : []),
    ],
    register(registry) {
      registry.registerPolicy(
        'policy.wikiskill',
        'src/policies/wikiskill/policy.yaml',
      );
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
            validationTaskIds: ['v1', 'v2'],
            testTaskIds: ['h1'],
          },
        },
      },
      bindings: {
        agent: { plugin: agent.id },
        proposer: { plugin: options.edit ? 'proposer.agent' : 'wiki.proposer' },
        evaluator: { plugin: 'wiki.grader' },
        selector: { plugin: 'wiki.selector' },
      },
      pluginRuntime: processRuntime(),
      ...options.patch,
    }),
  );
  return {
    ...f,
    calls,
    marker,
    get validations() {
      return validations;
    },
  };
}
