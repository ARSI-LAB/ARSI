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

import {
  roleNamePattern,
  type AgentRole,
} from '../shared/agent-editing/project.js';
import type { JsonSchema } from '../../contracts/index.js';
import {
  agentConfigSchema,
  type AgentEditingConfig as SharedConfig,
} from '../shared/agent-editing/schema.js';

export type AgentEditingConfig = SharedConfig & {
  delivery?: 'skill' | 'files' | 'authored';
  harnessEvidence?: 'legacy' | 'compact' | 'query';
  evidenceFocus?: 'quality' | 'resources' | 'tools' | 'latency' | 'usage';
  research?: { endpoint: string; query: string };
  subagents?: AgentRole[];
};

export const configSchema: JsonSchema = {
  ...agentConfigSchema,
  properties: {
    ...agentConfigSchema.properties,
    delivery: { enum: ['skill', 'files', 'authored'] },
    harnessEvidence: { enum: ['legacy', 'compact', 'query'] },
    evidenceFocus: {
      enum: ['quality', 'resources', 'tools', 'latency', 'usage'],
    },
    research: {
      type: 'object',
      additionalProperties: false,
      properties: {
        endpoint: { type: 'string', minLength: 1 },
        query: { type: 'string', minLength: 1, maxLength: 512 },
      },
      required: ['endpoint', 'query'],
    },
    subagents: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', pattern: roleNamePattern },
          description: { type: 'string', minLength: 1 },
          prompt: { type: 'string', 'x-rsi-path': 'file' },
        },
        required: ['name', 'description', 'prompt'],
      },
    },
  },
};
