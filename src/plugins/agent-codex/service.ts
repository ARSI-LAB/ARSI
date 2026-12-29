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

import { nativeAgentCommand } from '../shared/native-agent/executable.js';
import { codexCommand } from './executable.js';
import { withAgentExecutionTimeout } from '../../shared/agent-deadline.js';
import type {
  AgentInput,
  AgentOutput,
  OperationDefinition,
  Operation,
} from '../../contracts/index.js';
import { nativeDiagnostics } from '../shared/native-agent/diagnostics.js';
import { resolveNativeOptions } from '../shared/native-agent/options.js';
import { checkCodexAgent } from './doctor.js';

import { configSchema, type AgentCodexConfig } from './schema.js';
import { codexEnvironment } from './home.js';
import {
  runSession as runAppServerSession,
  type SessionOptions,
} from '../shared/app-server/session.js';

// Prepare one environment for all startup attempts. Keep the registered factory
// stable so existing experiments can still match their locked Agent identity.
async function runSession(options: SessionOptions): Promise<AgentOutput> {
  const env = await codexEnvironment(options.context);
  return runAppServerSession({
    ...options,
    command: { ...options.command, env },
  });
}

export const createAgentCodex: OperationDefinition<
  AgentInput,
  AgentOutput,
  AgentCodexConfig
>['create'] = async (config, ctx) => {
  ctx.event?.on('rsi/doctor', checkCodexAgent);
  const operation: Operation<AgentInput, AgentOutput> = {
    async execute(request, context) {
      if (request.role !== undefined)
        throw new Error('For Codex role delegation, use native spawn_agent');
      const { args: options, diagnosticValues } = resolveNativeOptions(
        config.options,
        configSchema.properties.options,
        'agent.codex config.options',
      );
      context.signal.throwIfAborted();
      const command = codexCommand(config.executable ?? 'codex');
      const native = await nativeAgentCommand(command.executable);
      return runSession({
        backend: 'agent.codex',
        command: {
          executable: native.command,
          args: [...native.args, ...command.args],
        },
        options,
        directory: request.cwd,
        request,
        context,
        signal: context.signal,
        ...nativeDiagnostics(context, diagnosticValues),
      });
    },
    async dispose() {},
  };
  return withAgentExecutionTimeout(operation, config.timeoutMs);
};
