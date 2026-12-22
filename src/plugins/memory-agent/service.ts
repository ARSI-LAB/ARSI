import { readFile } from 'node:fs/promises';
import type {
  MemoryInput,
  MemoryOutput,
  OperationDefinition,
  JsonObject,
} from '../../contracts/index.js';
import { object } from '../../shared/json.js';
import { parseConfig, validate } from '../../shared/schema.js';
import {
  assignmentsSchema,
  reviewSchema,
  type MemoryAgentConfig,
} from './schema.js';

export const createMemoryAgent: OperationDefinition<
  MemoryInput,
  MemoryOutput,
  MemoryAgentConfig
>['create'] = async (config, ctx) => {
  const prompt = async (name: string): Promise<string> =>
    readFile(new URL('./' + name + '.md', import.meta.url), 'utf8');
  const [lead, analyzer, organizer, request] = await Promise.all(
    ['lead_system', 'analyzer_system', 'organizer_system', 'work_request'].map(
      prompt,
    ),
  );
  const prompts = { lead, analyzer, organizer };
  ctx.event?.on('rsi/doctor', () => [
    {
      id: 'prompts',
      reason: 'Restore the bundled Memory role prompts and work request.',
      async check() {
        const recommender = await prompt('recommender_system');
        return [lead, analyzer, organizer, request, recommender].every(
          (value) => Boolean(value?.trim()),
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
          const { role, tools, cwd } = stage;
          const task =
            role === 'lead'
              ? request
              : role === 'analyzer'
                ? 'Review the assigned calls.'
                : 'Organize the reviewed changes and resolve outstanding conflicts.';
          const { text } = await stage.context.invokeAgent(config.agentRef, {
            cwd,
            tools,
            message: [
              prompts[role],
              task,
              JSON.stringify({
                goal: input.goal,
                constraints: input.constraints,
                ...stage.request,
              }),
            ].join('\n\n'),
          });
          const result: unknown = JSON.parse(text);
          if (role === 'lead') {
            validate(assignmentsSchema, result, 'Memory Lead tasks');
            if (!Array.isArray(result))
              throw new Error('Invalid Lead task list.');
            const tasks = result.map((value) => object(value));
            return {
              tasks: tasks.map((task, index) => ({
                ...task,
                id: 'task-' + (index + 1),
              })),
            };
          }
          return object(
            parseConfig<JsonObject>(
              reviewSchema,
              result,
              'Memory ' + role + ' review',
            ),
          );
        },
      );
    },
    async dispose() {},
  };
};
