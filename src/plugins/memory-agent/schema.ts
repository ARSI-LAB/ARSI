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

import type { JsonObject } from '../../contracts/index.js';
import type { MemoryCallRef } from '../../contracts/plugin-types/memory.js';
import { parseConfig } from '../../shared/schema.js';

export type MemoryAgentConfig = { agentRef: string; policyRef: string };
const text = { type: 'string', minLength: 1, pattern: '\\S' };
export const configSchema: JsonObject = {
  type: 'object',
  additionalProperties: false,
  required: ['agentRef', 'policyRef'],
  properties: {
    agentRef: { ...text, 'x-rsi-binding': 'contract.agent' },
    policyRef: { ...text, default: 'policy.memory.dreaming' },
  },
};

type Task = {
  calls: MemoryCallRef[];
  focus: string;
  compare?: MemoryCallRef[];
  experienceIds?: string[];
  observationIds?: string[];
};

function field(description: string, strict: boolean) {
  return { ...(strict ? text : { type: 'string' }), description };
}

// Keep constraints unsupported by some tool backends in the local parser.
function analysisPlanSchema(strict: boolean): JsonObject {
  const reference = {
    type: 'object',
    additionalProperties: false,
    required: ['origin', 'callId'],
    properties: {
      origin: field('Experiment ID copied from the current batch.', strict),
      callId: field(
        'Call ID paired with that origin in the current batch.',
        strict,
      ),
    },
  };
  const ids = (description: string) => ({
    type: 'array',
    description,
    items: strict ? text : { type: 'string' },
    ...(strict ? { uniqueItems: true } : {}),
  });
  return {
    type: 'object',
    additionalProperties: false,
    required: ['tasks'],
    properties: {
      tasks: {
        type: 'array',
        description:
          'Review tasks covering every supplied call. Reuse calls across tasks only for distinct questions.',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['calls', 'focus'],
          properties: {
            calls: {
              type: 'array',
              description:
                'Calls assigned to this Analyzer for evidence review. Assign at least one.',
              items: reference,
              ...(strict ? { minItems: 1 } : {}),
            },
            focus: field(
              'The question and conditions the Analyzer should verify.',
              strict,
            ),
            compare: {
              type: 'array',
              description:
                'Other calls in this batch used only for comparison. They do not count as assigned.',
              items: reference,
            },
            experienceIds: ids(
              'Existing topics relevant to this investigation.',
            ),
            observationIds: ids(
              'Existing findings to compare with the assigned calls.',
            ),
          },
        },
      },
    },
  };
}
function reviewSchema(strict: boolean): JsonObject {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['reviewed', 'report'],
    properties: {
      reviewed: {
        type: 'boolean',
        description:
          'True when complete, even without edits. False leaves work pending.',
      },
      report: field(
        'Summarize what you verified or changed and why any work remains.',
        strict,
      ),
    },
  };
}
export const analysisPlanToolSchema = analysisPlanSchema(false);
export const reviewToolSchema = reviewSchema(false);
const strictPlan = analysisPlanSchema(true);
const strictReview = reviewSchema(true);

export function parseAnalysisPlan(input: JsonObject): {
  tasks: (Task & { id: string })[];
} {
  const { tasks } = parseConfig<{ tasks: Task[] }>(
    strictPlan,
    input,
    'Memory Lead plan',
  );
  return {
    tasks: tasks.map((task, index) => ({ ...task, id: 'task-' + (index + 1) })),
  };
}

type Review = { reviewed: boolean; report: string };

export function parseReview(input: JsonObject): Review {
  return parseConfig<Review>(strictReview, input, 'Memory review');
}
