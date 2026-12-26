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

import { withAgentExecutionTimeout } from '../../shared/agent-deadline.js';
import { randomUUID } from 'node:crypto';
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

/** Pi runs its SDK in process and publishes observations through the runtime. */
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
            childSignal.throwIfAborted();
            const runId = `child-${randomUUID()}`;
            context.event.emit('rsi/agent-observation', {
              runId: parent.runId,
              event: {
                type: 'subagent.activity',
                activity: 'started',
                childRunId: runId,
                text: goal,
              },
            });
            return runTask(
              {
                cwd: parent.cwd,
                role,
                message: goal,
                runId,
                parentRunId: parent.runId,
              },
              childSignal,
            );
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
