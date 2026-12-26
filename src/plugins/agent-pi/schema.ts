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

import type { JsonSchema } from '../../contracts/index.js';

export type AgentPiConfig = {
  textOnly?: boolean;
  model?: string;
  base_url?: string;
  api_key?: string;
  maxTokens?: number;
  contextWindow?: number;
  thinkingLevel?: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
  retries?: number;
  retryBaseDelayMs?: number;
  /** Per-model-request timeout in milliseconds. */
  timeoutMs?: number;
  executionTimeoutMs?: number;
  settings?: { compaction?: { keepRecentTokens?: number } };
};

export const configDefaults = {
  model: '${MODEL_NAME}',
  base_url: '${MODEL_ENDPOINT}',
  api_key: '${MODEL_API_KEY}',
  contextWindow: 262144,
  thinkingLevel: 'low',
  retries: 0,
  retryBaseDelayMs: 1000,
} satisfies Partial<AgentPiConfig>;

export const configSchema: JsonSchema = {
  'x-rsi-agent-timeout': 'executionTimeoutMs',
  type: 'object',
  properties: {
    textOnly: { type: 'boolean' },
    model: { type: 'string', minLength: 1, default: configDefaults.model },
    base_url: {
      type: 'string',
      minLength: 1,
      default: configDefaults.base_url,
    },
    api_key: {
      type: 'string',
      pattern: '^\\$\\{[A-Za-z_][A-Za-z0-9_]*\\}$',
      default: configDefaults.api_key,
    },
    maxTokens: { type: 'integer', minimum: 1 },
    contextWindow: {
      type: 'integer',
      minimum: 1,
      default: configDefaults.contextWindow,
    },
    thinkingLevel: {
      enum: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'],
      default: configDefaults.thinkingLevel,
    },
    retries: {
      type: 'integer',
      minimum: 0,
      maximum: 10,
      default: configDefaults.retries,
    },
    retryBaseDelayMs: {
      type: 'integer',
      minimum: 0,
      maximum: 300000,
      default: configDefaults.retryBaseDelayMs,
    },
    settings: {
      type: 'object',
      additionalProperties: false,
      properties: {
        compaction: {
          type: 'object',
          additionalProperties: false,
          properties: {
            keepRecentTokens: {
              type: 'integer',
              minimum: 0,
              maximum: Number.MAX_SAFE_INTEGER,
            },
          },
        },
      },
    },
    executionTimeoutMs: { type: 'integer', minimum: 1, maximum: 2147483647 },
    timeoutMs: {
      type: 'integer',
      minimum: 1,
      maximum: 2147483647,
    },
  },
  additionalProperties: false,
};
