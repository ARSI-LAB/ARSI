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

import { nativeTask } from '../../shared/agent-memory.js';
import { shouldRetainAgentSession } from '../shared/native-agent/session.js';
import {
  withAgentToolServer,
  type AgentToolEndpoint,
} from '../shared/native-agent/tool-server.js';
import { withAgentExecutionTimeout } from '../../shared/agent-deadline.js';
import { nativeDiagnostics } from '../shared/native-agent/diagnostics.js';
import { observeNative } from '../shared/native-agent/observe.js';
import { resolveNativeSessionOptions } from '../shared/native-agent/options.js';
import {
  AgentOutputError,
  AgentSessionUnavailableError,
} from '../../contracts/runtime/errors.js';
import { writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  AgentInput,
  AgentOutput,
  OperationDefinition,
  Operation,
} from '../../contracts/index.js';
import { object, string } from '../../shared/json.js';
import { checkDshAgent } from './doctor.js';

import { configSchema, type AgentDshConfig } from './schema.js';
import { runDshProcess } from './process.js';
import { dshObservations } from './observations.js';
import { withDshSessionProject } from './session-project.js';

export const createAgentDsh: OperationDefinition<
  AgentInput,
  AgentOutput,
  AgentDshConfig
>['create'] = async (config, ctx) => {
  ctx.event?.on('rsi/doctor', checkDshAgent);
  const operation: Operation<AgentInput, AgentOutput> = {
    async execute(request, context) {
      if (request.role !== undefined)
        throw new Error('For DSH role delegation, use native subagents');
      const { args: options, diagnosticValues } = resolveNativeSessionOptions(
        config.options,
        configSchema.properties.options,
        'agent.dsh config.options',
        'dsh',
        context,
        request.sessionId,
      );
      if (
        request.capture &&
        options.some((option) =>
          /^--(?:session-id|resume|continue)(?:=|$)/.test(option),
        )
      )
        throw new Error('DSH workspace editing requires a new session');
      const run = async (
        directory: string,
        remember?: (sessionId: string) => Promise<void>,
        endpoint?: AgentToolEndpoint,
      ): Promise<AgentOutput> => {
        const scope = context.extend({ agentProject: directory });
        const { launch, record, redact } = nativeDiagnostics(
          scope,
          diagnosticValues,
          endpoint,
        );
        const patch = join(context.directory, 'dsh-launch.json');
        await writeFile(
          patch,
          JSON.stringify([
            ...(endpoint
              ? [
                  {
                    insert: [
                      {
                        id: 'arsi-task-tools',
                        name: '@deepseek-ai/dsh-mcp-client',
                        config: {
                          serverName: 'arsi',
                          transport: 'streamable-http',
                          ...endpoint,
                          failOnStartupError: true,
                        },
                      },
                    ],
                  },
                ]
              : []),
            {
              id: 'agent-instructions',
              disabled: false,
              config: {
                maxBytes: 65536,
                maxSourceBytes: 1048576,
                projectRootMarkers: ['.rsi-project'],
              },
            },
            {
              id: 'skill-filesystem',
              config: {
                customSkillDirs: [join(directory, '.agents', 'skills')],
              },
            },
          ]),
          { mode: 0o600 },
        );
        const observe = observeNative(
          dshObservations(record),
          record,
          context.signal,
        );
        let sessionId: string | undefined;
        let finalText: string | undefined;
        try {
          await runDshProcess(
            config.executable ?? 'dsh',
            request.sessionId
              ? [...options, '--session-id', request.sessionId]
              : options,
            patch,
            nativeTask(request),
            async (line) => {
              const event = object(JSON.parse(line));
              if (event.type === 'session') {
                if (sessionId !== undefined)
                  throw new Error('DSH emitted duplicate session events');
                sessionId = string(event.sessionId);
                await remember?.(sessionId);
              }
              observe(event);
              if (event.type === 'error') {
                if (
                  !sessionId &&
                  request.sessionId &&
                  (event.message ===
                    `session "${request.sessionId}" does not exist; omit --session-id to start a new Session` ||
                    event.message ===
                      'headless --session-id requires the sessionPersistence service; the Session would not survive this process')
                )
                  throw new AgentSessionUnavailableError(
                    'DSH session is unavailable',
                  );
                record({
                  runId: 'main',
                  ...(sessionId ? { native: { sessionId } } : {}),
                  event: {
                    type: 'run.finished',
                    status: 'failed',
                    nativeStatus: 'error',
                    error: String(event.message),
                  },
                });
                throw new Error(
                  `DSH execution failed: ${redact(String(event.message))}`,
                );
              } else if (event.type === 'final') {
                if (
                  !sessionId ||
                  event.sessionId !== sessionId ||
                  finalText !== undefined
                )
                  throw new Error('Invalid DSH final session');
                const reason = object(event.reason).kind;
                record({
                  runId: 'main',
                  native: { sessionId },
                  event: {
                    type: 'run.finished',
                    status: reason === 'completed' ? 'completed' : 'unknown',
                    ...(typeof reason === 'string'
                      ? { nativeStatus: reason }
                      : {}),
                  },
                });
                if (reason !== 'completed')
                  throw new Error('DSH task did not complete');
                if (typeof event.text !== 'string')
                  throw new AgentOutputError(
                    'DSH completed without a text answer',
                  );
                finalText = event.text;
              }
            },
            launch,
            { record },
          );
          if (finalText === undefined)
            throw new Error('DSH returned no final result');
          return {
            text: finalText,
            ...(shouldRetainAgentSession(request, context) && sessionId
              ? { sessionId }
              : {}),
          };
        } finally {
          await rm(patch, { force: true });
        }
      };
      return withDshSessionProject(
        request,
        options,
        context,
        (directory, remember) =>
          withAgentToolServer(
            request,
            context.extend({ agentProject: directory }),
            (endpoint) => run(directory, remember, endpoint),
          ),
      );
    },
    async dispose() {},
  };
  return withAgentExecutionTimeout(operation, config.timeoutMs);
};
