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

import { defineContract } from '../contract.js';
import type { JsonObject } from '../json.js';
import type { AgentTool } from './agent.js';
import type { RuntimeContext } from '../runtime/context.js';

export type MemoryCallRef = { origin: string; callId: string };
export type MemoryInput = {
  origin: string;
  library: string;
  trigger: 'loop' | 'after-step' | 'experiment-end' | 'backfill';
  constraints: JsonObject;
  callIds?: string[];
};
export type MemoryCallResult = MemoryCallRef & {
  status: 'processed' | 'pending';
  reason: string;
  fingerprint: string;
};
export type MemoryOutput = {
  status: 'updated' | 'no-change' | 'skipped' | 'failed';
  reason: string;
  processedRefs: MemoryCallRef[];
  results?: MemoryCallResult[];
  warnings?: string[];
};
export type MemoryStage = {
  role: 'lead' | 'analyzer' | 'organizer';
  context: RuntimeContext;
  cwd: string;
  tools: AgentTool[];
  request: JsonObject;
  /** Validate a proposed result against this stage without changing review state. */
  validateResult?(
    result: JsonObject,
    signal?: AbortSignal,
  ): void | Promise<void>;
};
/** Scoped to an admitted Memory call. The runtime owns selection, execution and durable acceptance. */
export interface MemoryRuntime {
  runPolicy(
    context: RuntimeContext,
    policyRef: string,
    invoke: (stage: MemoryStage) => Promise<JsonObject>,
  ): Promise<MemoryOutput>;
}
const reference = { type: 'string', minLength: 1 };
const refFields = { origin: reference, callId: reference };
export const memoryCallRefSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['origin', 'callId'],
  properties: refFields,
};
export const memoryContract = defineContract({
  id: 'contract.memory',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['origin', 'library', 'trigger', 'constraints'],
    properties: {
      origin: reference,
      library: reference,
      trigger: { enum: ['loop', 'after-step', 'experiment-end', 'backfill'] },
      constraints: { type: 'object' },
      callIds: { type: 'array', items: reference, uniqueItems: true },
    },
  },
  output_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['status', 'reason', 'processedRefs'],
    properties: {
      status: { enum: ['updated', 'no-change', 'skipped', 'failed'] },
      reason: { type: 'string' },
      processedRefs: {
        type: 'array',
        uniqueItems: true,
        items: memoryCallRefSchema,
      },
      results: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['origin', 'callId', 'status', 'reason', 'fingerprint'],
          properties: {
            ...refFields,
            status: { enum: ['processed', 'pending'] },
            reason: { type: 'string' },
            fingerprint: reference,
          },
        },
      },
      warnings: { type: 'array', items: { type: 'string' } },
    },
  },
});

/** Internal Policy calls are executed in the parent Memory scope, without registering tools as plugins. */
export const memoryStageContract = defineContract({
  id: 'contract.memory.stage',
  input_schema: {
    type: 'object',
    required: ['role'],
    additionalProperties: false,
    properties: {
      role: { enum: ['lead', 'analyzer', 'organizer'] },
      task: { type: 'object' },
      reports: { type: 'array', items: { type: 'object' } },
    },
  },
  output_schema: {
    type: 'object',
    properties: {
      tasks: { type: 'array', items: { type: 'object' } },
      reviewed: { type: 'boolean' },
      report: { type: 'string' },
    },
  },
});
