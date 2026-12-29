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

export type MemoryInput = {
  origin: string;
  library: string;
  trigger:
    | 'session-completed'
    | 'loop'
    | 'after-step'
    | 'policy-completed'
    | 'backfill';
  constraints: JsonObject;
  sourceSnapshot: string;
  overview: JsonObject[];
};
export type MemoryOutput = {
  status: 'updated' | 'no-change' | 'skipped' | 'failed';
  reason: string;
  taskCount: number;
  findingCount: number;
  globalMemoryVersion: string | null;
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

const text = { type: 'string', minLength: 1 };
const count = { type: 'integer', minimum: 0 };
const records = { type: 'array', items: { type: 'object' } };
export const memoryContract = defineContract({
  id: 'contract.memory',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: [
      'origin',
      'library',
      'trigger',
      'constraints',
      'sourceSnapshot',
      'overview',
    ],
    properties: {
      origin: text,
      library: text,
      trigger: {
        enum: [
          'session-completed',
          'loop',
          'after-step',
          'policy-completed',
          'backfill',
        ],
      },
      constraints: { type: 'object' },
      sourceSnapshot: text,
      overview: records,
    },
  },
  output_schema: {
    type: 'object',
    additionalProperties: false,
    required: [
      'status',
      'reason',
      'taskCount',
      'findingCount',
      'globalMemoryVersion',
    ],
    properties: {
      status: { enum: ['updated', 'no-change', 'skipped', 'failed'] },
      reason: text,
      taskCount: count,
      findingCount: count,
      globalMemoryVersion: { type: ['string', 'null'] },
      warnings: { type: 'array', items: text },
    },
  },
});

/** Internal stage invocations remain within the parent Memory budget. */
export const memoryStageContract = defineContract({
  id: 'contract.memory.stage',
  input_schema: {
    type: 'object',
    required: ['role'],
    additionalProperties: false,
    properties: {
      role: { enum: ['lead', 'analyzer', 'organizer'] },
      task: { type: 'object' },
      reports: records,
    },
  },
  output_schema: {
    type: 'object',
    properties: {
      tasks: records,
      findings: records,
      topics: records,
      report: text,
    },
  },
});
