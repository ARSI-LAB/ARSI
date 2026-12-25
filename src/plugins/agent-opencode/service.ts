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
  checkProjectOverride,
  shouldRetainAgentSession,
} from '../shared/native-agent/session.js';
import { withAgentExecutionTimeout } from '../../shared/agent-deadline.js';
import type {
  AgentInput,
  AgentOutput,
  OperationDefinition,
  Operation,
} from '../../contracts/index.js';
import { nativeDiagnostics } from '../shared/native-agent/diagnostics.js';
import { resolveNativeSessionOptions } from '../shared/native-agent/options.js';
import { checkOpenCodeAgent } from './doctor.js';
import { withAgentToolServer } from '../shared/native-agent/tool-server.js';
import { argvOptionsSchema, type AgentOpenCodeConfig } from './schema.js';
import { addToolConfig, launchEnvironment, runSession } from './session.js';

export const createAgentOpenCode: OperationDefinition<
  AgentInput,
  AgentOutput,
  AgentOpenCodeConfig
>['create'] = async (config, ctx) => {
  ctx.event?.on('rsi/doctor', checkOpenCodeAgent);
  const operation: Operation<AgentInput, AgentOutput> = {
    async execute(request, context) {
      if (request.role !== undefined)
        throw new Error(
          'OpenCode role dispatch is not supported by this adapter; use native delegation',
        );
      const { args: options, diagnosticValues } = resolveNativeSessionOptions(
        config.options,
        argvOptionsSchema,
        'agent.opencode config.options',
        'opencode',
        context,
        request.sessionId,
      );
      const continuingSession = options.some((option) =>
        /^(?:--(?:continue|session)(?:=|$)|-[^-][^=]*[cs]|-[cs])/.test(option),
      );
      if (
        continuingSession ||
        options.some((option) =>
          /^(?:--(?:worktree|dir|attach)(?:=|$)|-[^-][^=]*w|-w)/.test(option),
        )
      )
        checkProjectOverride('OpenCode', request, context);
      return withAgentToolServer(request, context, (endpoint) => {
        const scope = context.extend({ agentProject: request.cwd });
        const env = launchEnvironment(request.cwd);
        return runSession({
          config: { ...config, options },
          env: endpoint ? addToolConfig(env, endpoint) : env,
          request,
          retainSession: shouldRetainAgentSession(request, context),
          signal: scope.signal,
          ...nativeDiagnostics(scope, diagnosticValues, endpoint),
        });
      });
    },
    async dispose() {},
  };
  return withAgentExecutionTimeout(operation, config.timeoutMs);
};
