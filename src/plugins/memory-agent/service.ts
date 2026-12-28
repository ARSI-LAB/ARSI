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

import { readFile } from 'node:fs/promises';
import type {
  MemoryInput,
  MemoryOutput,
  OperationDefinition,
} from '../../contracts/index.js';
import { invokeAgentWithResult } from '../../shared/agent-result.js';
import {
  analysisPlanToolSchema,
  parseAnalysisPlan,
  parseReview,
  organizerToolSchema,
  parseOrganization,
  reviewToolSchema,
  type MemoryAgentConfig,
} from './schema.js';

export const createMemoryAgent: OperationDefinition<
  MemoryInput,
  MemoryOutput,
  MemoryAgentConfig
>['create'] = async (config, ctx) => {
  const prompt = async (name: string): Promise<string> =>
    readFile(new URL('./' + name + '.md', import.meta.url), 'utf8');
  const [lead, analyzer, organizer] = await Promise.all(
    ['lead_system', 'analyzer_system', 'organizer_system'].map(prompt),
  );
  const prompts = { lead, analyzer, organizer };
  ctx.event?.on('rsi/doctor', () => [
    {
      id: 'prompts',
      reason: 'Restore the bundled Memory role prompts.',
      async check() {
        return Object.values(prompts).every((value) => Boolean(value?.trim()));
      },
    },
  ]);
  return {
    async execute(input, context) {
      if (!context.memory)
        throw new Error('Memory requires a Runtime consolidation scope.');
      return context.memory.runPolicy(
        context,
        config.policyRef,
        async (stage) => {
          const { role, tools, cwd, validateResult } = stage;
          const request = {
            cwd,
            tools,
            message: [
              prompts[role],
              JSON.stringify({
                ...(role === 'lead' ? { constraints: input.constraints } : {}),
                ...stage.request,
              }),
            ].join('\n\n'),
          };
          if (role === 'lead')
            return invokeAgentWithResult(
              stage.context,
              config.agentRef,
              request,
              {
                description: 'Submit the completed analysis plan.',
                inputSchema: analysisPlanToolSchema,
                parse: parseAnalysisPlan,
                validateResult,
              },
            );
          return invokeAgentWithResult(
            stage.context,
            config.agentRef,
            request,
            {
              description:
                role === 'analyzer'
                  ? 'Report supported findings or return an empty list.'
                  : 'Submit topic placements and optional category edits.',
              inputSchema:
                role === 'organizer' ? organizerToolSchema : reviewToolSchema,
              parse: role === 'organizer' ? parseOrganization : parseReview,
              validateResult,
            },
          );
        },
      );
    },
    async dispose() {},
  };
};
