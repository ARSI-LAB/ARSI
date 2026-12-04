import { withAgentExecutionTimeout } from '../shared/agent-timeout.js';
import { randomUUID } from 'node:crypto';
import { isRetryableAgentOutputError } from '../../contracts/runtime/errors.js';
import {
  formatCorrection,
  maxAgentFormatRetries,
} from '../../shared/agent-output.js';
import type {
  AgentInput,
  AgentOutput,
  OperationDefinition,
  Operation,
} from '../../contracts/index.js';
import { checkPiAgent } from './doctor.js';

import { configDefaults, type AgentPiConfig } from './schema.js';
import { createPiSession, type PiTask } from './session.js';
export { resolveModelConfig } from './session.js';

/** Pi uses its SDK in process; observations and budget charges are explicit calls. */
export const createAgentPi: OperationDefinition<
  AgentInput,
  AgentOutput,
  AgentPiConfig
>['create'] = async (config, ctx) => {
  ctx.event?.on('rsi/doctor', checkPiAgent);
  const contextWindow = config.contextWindow ?? configDefaults.contextWindow;
  if (config.maxTokens !== undefined && config.maxTokens > contextWindow)
    throw new Error('agent.pi maxTokens must not exceed contextWindow');
  const operation: Operation<AgentInput, AgentOutput> = {
    async execute(request, context) {
      async function runTask(
        task: PiTask,
        signal: AbortSignal,
      ): Promise<AgentOutput> {
        const session = await createPiSession(
          config,
          async (role, goal, parent, childSignal) => {
            let message = goal;
            for (let retry = 0; ; retry++) {
              childSignal.throwIfAborted();
              const runId = `child-${randomUUID()}`;
              context.event.emit('rsi/agent-observation', {
                runId: parent.runId,
                event: {
                  type: 'subagent.activity',
                  activity: 'started',
                  childRunId: runId,
                  text: message,
                },
              });
              try {
                return await runTask(
                  {
                    ...parent,
                    role,
                    message,
                    runId,
                    parentRunId: parent.runId,
                    outputSchema: {
                      type: 'object',
                      properties: { findings: { type: 'string' } },
                      required: ['findings'],
                      additionalProperties: false,
                    },
                  },
                  childSignal,
                );
              } catch (error) {
                childSignal.throwIfAborted();
                if (!isRetryableAgentOutputError(error)) throw error;
                if (retry === maxAgentFormatRetries)
                  return {
                    findings:
                      'No usable specialist findings were available after format retries.',
                  };
                message = formatCorrection(goal, retry + 1, error);
              }
            }
          },
        );
        return session.execute(task, context.extend({ signal }));
      }
      return runTask(
        {
          ...request,
          cwd: request.cwd,
          runId: 'main',
          parentRunId: null,
        },
        context.signal,
      );
    },
    async dispose() {},
  };
  return withAgentExecutionTimeout(operation, config.executionTimeoutMs);
};
