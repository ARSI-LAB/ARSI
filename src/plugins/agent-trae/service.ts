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

import type {
  AgentInput,
  AgentOutput,
  OperationDefinition,
  Operation,
} from '../../contracts/index.js';
import { withAgentExecutionTimeout } from '../../shared/agent-deadline.js';
import { runSession } from '../shared/app-server/session.js';
import { nativeDiagnostics } from '../shared/native-agent/diagnostics.js';
import { nativeAgentCommand } from '../shared/native-agent/executable.js';
import { resolveNativeOptions } from '../shared/native-agent/options.js';
import { checkTraeAgent } from './doctor.js';
import { configSchema, type AgentTraeConfig } from './schema.js';

export const createAgentTrae: OperationDefinition<
  AgentInput,
  AgentOutput,
  AgentTraeConfig
>['create'] = async (config, ctx) => {
  ctx.event?.on('rsi/doctor', checkTraeAgent);
  const operation: Operation<AgentInput, AgentOutput> = {
    async execute(request, context) {
      if (request.role !== undefined)
        throw new Error('For TRAE CLI role delegation, use native subagents');
      const { args: options, diagnosticValues } = resolveNativeOptions(
        config.options,
        configSchema.properties.options,
        'agent.trae config.options',
      );
      context.signal.throwIfAborted();
      const native = await nativeAgentCommand(config.executable ?? 'traecli');
      return runSession({
        backend: 'agent.trae',
        command: { executable: native.command, args: native.args },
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
