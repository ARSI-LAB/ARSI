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

import { recordSchema } from '../../contracts/models/measurement.js';
import {
  messageTemplatesSchema,
  type MessageTemplates,
} from '../shared/agent-editing/task-message.js';

const summaryTemplateStages = ['summarize', 'summarize-metrics'] as const;

export type OperatorSummarizerConfig = {
  agentRef: string;
  promptFile: string;
  modelRequestTimeoutMs?: number;
  messageTemplates?: MessageTemplates<(typeof summaryTemplateStages)[number]>;
};

export const configSchema = recordSchema(
  {
    agentRef: {
      type: 'string',
      minLength: 1,
      default: 'agent',
      'x-rsi-binding': 'contract.agent',
    },
    promptFile: { type: 'string', minLength: 1, 'x-rsi-path': 'file' },
    messageTemplates: messageTemplatesSchema(...summaryTemplateStages),
    modelRequestTimeoutMs: { type: 'integer', minimum: 0, maximum: 2147483647 },
  },
  ['promptFile'],
);
