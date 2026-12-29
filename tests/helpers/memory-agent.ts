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

import { fileURLToPath } from 'node:url';
import {
  memoryStageContract,
  agentContract,
  type AgentInput,
  type AgentOutput,
  type OperationDefinition,
  type RuntimeContext,
  type JsonObject,
} from '../../src/contracts/index.js';
import { memoryDefinition } from '../../src/plugins/memory-agent/index.js';
import type { Registry } from '../../src/runtime/registry/index.js';
import { object, string } from '../../src/shared/json.js';

export function registerMemory(registry: Registry): () => void {
  const unregister = registry.registerOperation(memoryDefinition);
  registry.registerContract(memoryStageContract);
  registry.registerPolicy(
    'policy.memory.dreaming',
    fileURLToPath(
      new URL('../../src/policies/memory/dreaming.yaml', import.meta.url),
    ),
  );
  return unregister;
}

export type AgentHandler = (
  request: AgentInput,
  ctx: RuntimeContext,
  config: JsonObject,
) => Promise<AgentOutput>;
export function scriptedAgent(
  handler: AgentHandler,
): OperationDefinition<AgentInput, AgentOutput> {
  return {
    id: 'test.backend',
    contract: agentContract,
    configSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { model: { type: 'string' } },
    },
    async create(config) {
      return {
        execute: (request, ctx) => handler(request, ctx, config),
        async dispose() {},
      };
    },
  };
}
export function messageData(text: string): JsonObject {
  return object(JSON.parse(text.slice(text.lastIndexOf('\n') + 1)));
}
export async function submit(
  ctx: RuntimeContext,
  input: JsonObject,
): Promise<AgentOutput> {
  await ctx.callAgentTool('submit_result', input);
  return { text: 'Finished.' };
}
/** Exercise selective reads against the real training view and publish a single supported lesson. */
export async function reviewMeasurements(
  input: JsonObject,
  ctx: RuntimeContext,
  lesson: string,
  onLead?: (data: JsonObject) => void,
): Promise<JsonObject | undefined> {
  if (
    !Array.isArray(input.tools) ||
    !input.tools.some((tool) => object(tool).name === 'submit_result') ||
    !input.tools.some((tool) => object(tool).name === 'session_query')
  )
    return;
  const data = messageData(string(input.message));
  if (Array.isArray(data.overview)) {
    onLead?.(data);
    const sessions = data.overview.map((row) => object(row).sessionId!);
    return submit(ctx, {
      tasks: [
        { id: 'train', question: 'Check training measurements', sessions },
      ],
      findings: [],
    });
  }
  if (Array.isArray(data.findings)) {
    const current = object(
      await ctx.callAgentTool('global_query', { topic: 'Measured changes' }),
    );
    const exists =
      Array.isArray(current.items) &&
      current.items.some((item) => object(item).finding === lesson);
    return submit(ctx, {
      report: 'Reviewed training receipts.',
      topics: exists
        ? []
        : [
            {
              id: 'T01',
              category: 'Evaluation',
              topic: 'Measured changes',
              summary: 'Review training outcomes',
              findings: data.findings.map((item) => object(item).id!),
            },
          ],
    });
  }
  const sessions = object(data.task).sessions;
  if (!Array.isArray(sessions)) throw new Error('Missing Sessions');
  const refs = new Set<string>();
  for (const sessionId of sessions) {
    const links = new Set<string>();
    for (let page = 1; ; page++) {
      const result = object(
        await ctx.callAgentTool('session_query', { sessionId, page }),
      );
      if (!Array.isArray(result.items)) throw new Error('Missing receipts');
      for (const row of result.items) {
        const ids = object(row).links;
        if (Array.isArray(ids))
          for (const id of ids)
            if (/^M\d+$/.test(string(id))) links.add(string(id));
      }
      if (!result.nextPage) break;
    }
    for (const id of links) {
      const detail = object(
        await ctx.callAgentTool('session_query', { sessionId, id }),
      );
      if (/score|metric/i.test(string(detail.text)))
        refs.add(string(detail.evidence));
    }
  }
  return submit(ctx, {
    findings: refs.size
      ? [
          {
            finding: lesson,
            conditions: { split: 'train' },
            evidence: [...refs],
          },
        ]
      : [],
  });
}
