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

const ids = { type: 'array', items: text, uniqueItems: true };
const loadTask = {
  type: 'object',
  required: ['id', 'question', 'sessions'],
  additionalProperties: false,
  properties: { id: text, question: text, sessions: { ...ids, minItems: 1 } },
};
const findings = {
  type: 'array',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['finding', 'conditions', 'evidence'],
    properties: {
      finding: text,
      conditions: {
        type: 'object',
        minProperties: 1,
        description:
          'Observed conditions such as model, framework, hardware, dtype, shape or scope.',
      },
      advice: text,
      evidence: {
        ...ids,
        minItems: 1,
        description:
          'Evidence keys returned by session_query for actual reads.',
      },
    },
  },
};
export const analysisPlanToolSchema: JsonObject = {
  type: 'object',
  required: ['tasks', 'findings'],
  additionalProperties: false,
  properties: { tasks: { type: 'array', items: loadTask }, findings },
};
export const reviewToolSchema: JsonObject = {
  type: 'object',
  required: ['findings'],
  additionalProperties: false,
  properties: { findings, report: text },
};
export const organizerToolSchema: JsonObject = {
  type: 'object',
  required: ['topics', 'report'],
  additionalProperties: false,
  properties: {
    report: text,
    categories: {
      ...ids,
      description: 'Optional complete list of categories after reorganization.',
    },
    topics: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'topic', 'summary', 'category', 'findings'],
        properties: {
          id: text,
          topic: text,
          category: text,
          summary: text,
          keywords: ids,
          findings: {
            ...ids,
            description:
              'IDs of supplied findings to add here. Omit duplicates.',
          },
          move: {
            ...ids,
            description:
              'Existing finding IDs to move here without changing evidence.',
          },
          merge: {
            ...ids,
            description:
              'Existing topic IDs to merge into this topic, retaining every finding.',
          },
        },
      },
    },
  },
};
export function parseAnalysisPlan(input: JsonObject): JsonObject {
  return parseConfig<JsonObject>(
    analysisPlanToolSchema,
    input,
    'Memory Lead plan',
  );
}
export function parseReview(input: JsonObject): JsonObject {
  return parseConfig<JsonObject>(
    reviewToolSchema,
    input,
    'Memory investigation',
  );
}
export function parseOrganization(input: JsonObject): JsonObject {
  return parseConfig<JsonObject>(
    organizerToolSchema,
    input,
    'Memory publication',
  );
}
