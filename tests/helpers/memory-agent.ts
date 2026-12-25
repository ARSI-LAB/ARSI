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
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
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
export function assignments(data: JsonObject): JsonObject[] {
  if (!Array.isArray(data.calls)) throw new Error('Missing call list');
  return data.calls.map((call) => ({
    calls: [{ origin: object(call).origin, callId: object(call).callId }],
    focus: 'Verify execution.',
  }));
}
export async function listAssignment(
  data: JsonObject,
  ctx: RuntimeContext,
): Promise<JsonObject> {
  const calls = object(data.task).calls;
  if (!Array.isArray(calls)) throw new Error('Missing assigned calls.');
  const first = object(calls[0]);
  return object(
    await ctx.callAgentTool('memory_read', {
      origin: string(first.origin),
      callId: string(first.callId),
    }),
  );
}
async function readMaterial(ctx: RuntimeContext, ref: string): Promise<string> {
  const file = object(await ctx.callAgentTool('material_path', { ref }));
  return readFile(join(ctx.agentProject!, string(file.path)), 'utf8');
}
export async function inspectAssignment(
  data: JsonObject,
  ctx: RuntimeContext,
): Promise<JsonObject> {
  const catalog = await listAssignment(data, ctx);
  if (!Array.isArray(catalog.materials)) throw new Error('Missing materials.');
  if (catalog.materials.length)
    await readMaterial(ctx, string(object(catalog.materials[0]).ref));
  return catalog;
}
export async function submit(
  ctx: RuntimeContext,
  input: JsonObject,
): Promise<AgentOutput> {
  await ctx.callAgentTool('submit_result', input);
  return { text: 'Finished.' };
}
export function reviewed(ctx: RuntimeContext): Promise<AgentOutput> {
  return submit(ctx, { reviewed: true, report: 'Verified.' });
}

/** A deterministic Agent backend for integration with real Policy and measurement fixtures. */
export async function reviewMeasurements(
  input: JsonObject,
  ctx: RuntimeContext,
  lesson: string,
  onLead?: (data: JsonObject) => void,
): Promise<JsonObject | undefined> {
  if (ctx.bindingId === '_recommender') {
    const hits = await ctx.callAgentTool('memory_search', {});
    if (!Array.isArray(hits) || !hits.length)
      throw new Error('No topic to recommend.');
    const topic = object(
      await ctx.callAgentTool('memory_read', { id: object(hits[0]).id }),
    );
    if (!Array.isArray(topic.observations)) throw new Error('No observations.');
    return submit(ctx, { observationIds: [object(topic.observations[0]).id] });
  }
  if (
    input.memory ||
    !Array.isArray(input.tools) ||
    !input.tools.some((tool) => object(tool).name === 'memory_search')
  )
    return;
  const data = messageData(string(input.message));
  if (Array.isArray(data.calls)) {
    onLead?.(data);
    const calls = data.calls.map((item) => ({
      origin: object(item).origin,
      callId: object(item).callId,
    }));
    return submit(ctx, {
      tasks: [{ focus: 'Check training measurements', calls }],
    });
  }
  if (data.task) {
    const calls = object(data.task).calls;
    if (!Array.isArray(calls)) throw new Error('Missing calls.');
    const refs: string[] = [];
    for (const ref of calls) {
      const catalog = object(
        await ctx.callAgentTool('memory_read', object(ref)),
      );
      if (!Array.isArray(catalog.materials))
        throw new Error('Missing materials.');
      const measurements = catalog.materials
        .map((item) => object(item))
        .filter((material) =>
          string(material.name).startsWith('measurement measurement-'),
        );
      if (!measurements.length && catalog.materials.length)
        await readMaterial(ctx, string(object(catalog.materials[0]).ref));
      for (const material of measurements) {
        const content = await readMaterial(ctx, string(material.ref));
        if (/score/i.test(content)) refs.push(string(material.ref));
      }
    }
    const topics = await ctx.callAgentTool('memory_search', {});
    if (!Array.isArray(topics)) throw new Error('Expected search results.');
    if (!topics.length && refs.length) {
      await ctx.callAgentTool('memory_write', {
        topic: 'Measured changes',
        changes: [
          {
            op: 'add_observation',
            observation: { finding: lesson, evidence: refs },
          },
        ],
      });
    }
  }
  return reviewed(ctx);
}
