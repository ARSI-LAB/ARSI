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

import type { JsonSchema } from '../../../contracts/index.js';
import {
  runtimeEvolutionEvidenceViews,
  type RuntimeEvolutionEvidenceView,
} from '../../../contracts/runtime-evolution.js';
import {
  messageTemplatesSchema,
  type MessageTemplates,
} from './task-message.js';

export type AgentEditingConfig = {
  prompt: string;
  agentRef?: string;
  evidenceView?: RuntimeEvolutionEvidenceView;
  evidenceMaxBytes?: number;
  skills?: string[];
  messageTemplates?: MessageTemplates;
};

export type RuntimeEvolutionAgentConfig = Omit<
  AgentEditingConfig,
  'evidenceView' | 'evidenceMaxBytes'
>;

export const agentConfigSchema = {
  type: 'object',
  properties: {
    agentRef: {
      type: 'string',
      default: 'agent.default',
      'x-rsi-binding': 'contract.agent',
    },
    prompt: { type: 'string', 'x-rsi-path': 'file' },
    messageTemplates: messageTemplatesSchema(),
    evidenceView: {
      enum: [...runtimeEvolutionEvidenceViews],
      default: 'execution',
    },
    evidenceMaxBytes: {
      type: 'integer',
      minimum: 1,
    },
    skills: {
      type: 'array',
      items: { type: 'string', 'x-rsi-path': 'directory' },
      default: [],
    },
  },
  required: ['prompt'],
  additionalProperties: false,
} satisfies JsonSchema;

/** The runtime evolution coordinator selects the evidence view before the editor runs. */
export function runtimeEvolutionAgentConfigSchema(prompt: string): JsonSchema {
  const { agentRef, skills, messageTemplates } = agentConfigSchema.properties;
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      agentRef,
      skills,
      messageTemplates,
      prompt: { ...agentConfigSchema.properties.prompt, default: prompt },
    },
  };
}
