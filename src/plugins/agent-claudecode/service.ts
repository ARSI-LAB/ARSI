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
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withAgentToolServer } from '../shared/native-agent/tool-server.js';
import { withAgentExecutionTimeout } from '../../shared/agent-deadline.js';
import type {
  AgentInput,
  AgentOutput,
  OperationDefinition,
  Operation,
} from '../../contracts/index.js';
import { nativeDiagnostics } from '../shared/native-agent/diagnostics.js';
import { resolveNativeSessionOptions } from '../shared/native-agent/options.js';
import { checkClaudeCodeAgent } from './doctor.js';

import { configSchema, type AgentClaudeCodeConfig } from './schema.js';
import { runSession } from './session.js';
import { requireClaudeCodeVersion } from './version.js';

export const createAgentClaudeCode: OperationDefinition<
  AgentInput,
  AgentOutput,
  AgentClaudeCodeConfig
>['create'] = async (config, ctx) => {
  ctx.event?.on('rsi/doctor', checkClaudeCodeAgent);
  const operation: Operation<AgentInput, AgentOutput> = {
    async execute(request, context) {
      if (request.role !== undefined)
        throw new Error('For Claude Code role delegation, use native Agent');
      const { args: options, diagnosticValues } = resolveNativeSessionOptions(
        config.options,
        configSchema.properties.options,
        'agent.claudecode config.options',
        'claude',
        context,
        request.sessionId,
      );
      if (
        options.some((option) =>
          /^(?:--(?:worktree|continue|resume|from-pr|bg|background|remote|cloud|environment|teleport)(?:=|$)|-[crw])/.test(
            option,
          ),
        )
      )
        checkProjectOverride('Claude Code', request, context);
      const probe = context.extend({
        signal: AbortSignal.any([context.signal, AbortSignal.timeout(5000)]),
      });
      await requireClaudeCodeVersion(
        config.executable ?? 'claude',
        (spec, onLine) => probe.runAgentProcess(spec, onLine),
      );
      probe.signal.throwIfAborted();
      return withAgentToolServer(request, context, async (endpoint) => {
        const temporary = endpoint
          ? await mkdtemp(join(context.directory, 'claude-mcp-'))
          : undefined;
        try {
          let taskOptions: string[] = [];
          if (temporary && endpoint) {
            const path = join(temporary, 'mcp.json');
            await writeFile(
              path,
              JSON.stringify({
                mcpServers: {
                  arsi: { type: 'http', alwaysLoad: true, ...endpoint },
                },
              }),
              { mode: 0o600 },
            );
            taskOptions = ['--mcp-config', path];
          }
          return await runSession({
            config: { ...config, options: [...options, ...taskOptions] },
            request,
            retainSession:
              shouldRetainAgentSession(request, context) ||
              options.some((option) =>
                /^(?:--(?:session-id|continue|resume|from-pr)(?:=|$)|-[cr])/.test(
                  option,
                ),
              ),
            signal: context.signal,
            ...nativeDiagnostics(context, diagnosticValues, endpoint),
          });
        } finally {
          if (temporary) await rm(temporary, { recursive: true, force: true });
        }
      });
    },
    async dispose() {},
  };
  return withAgentExecutionTimeout(operation, config.timeoutMs);
};
