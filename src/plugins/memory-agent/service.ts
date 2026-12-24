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
  const prompts = {
    lead: [lead],
    analyzer: [analyzer, 'Review the assigned calls.'],
    organizer: [
      organizer,
      'Organize the reviewed changes and resolve outstanding conflicts.',
    ],
  };
  ctx.event?.on('rsi/doctor', () => [
    {
      id: 'prompts',
      reason: 'Restore the bundled Memory role prompts.',
      async check() {
        const recommender = await prompt('recommender_system');
        return [lead, analyzer, organizer, recommender].every((value) =>
          Boolean(value?.trim()),
        );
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
              ...prompts[role],
              JSON.stringify({
                constraints: input.constraints,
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
                  ? 'Submit the review of the assigned calls.'
                  : 'Submit the reconciliation report.',
              inputSchema: reviewToolSchema,
              parse: parseReview,
              validateResult,
            },
          );
        },
      );
    },
    async dispose() {},
  };
};
