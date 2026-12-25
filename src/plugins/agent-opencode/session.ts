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
import { observeNative } from '../shared/native-agent/observe.js';
import {
  AgentOutputError,
  AgentSessionUnavailableError,
} from '../../contracts/runtime/errors.js';
import { openCodeObservations } from './observations.js';
import type {
  AgentObservation,
  AgentProcessLauncher,
} from '../../contracts/index.js';
import type {
  AgentInput,
  AgentOutput,
  JsonObject,
} from '../../contracts/index.js';
import { object } from '../../shared/json.js';
import { runNativeJsonProcess } from '../shared/native-agent/json-process.js';
import type { AgentOpenCodeConfig } from './schema.js';

/** Retain native provider settings and normal host environment. */
export function launchEnvironment(directory: string): NodeJS.ProcessEnv {
  return { ...process.env, PWD: directory };
}

export function addToolConfig(
  env: NodeJS.ProcessEnv,
  endpoint: import('../shared/native-agent/tool-server.js').AgentToolEndpoint,
): NodeJS.ProcessEnv {
  const content = env.OPENCODE_CONFIG_CONTENT?.trim();
  let config: JsonObject = {};
  if (content) {
    try {
      // Match strings first so JSONC markers inside values stay intact.
      const json = content
        .replace(
          /"(?:\\[\s\S]|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,
          (token) => (token.startsWith('"') ? token : ' '),
        )
        .replace(/"(?:\\[\s\S]|[^"\\])*"|,(?=\s*[}\]])/g, (token) =>
          token === ',' ? '' : token,
        );
      config = object(JSON.parse(json));
    } catch {
      throw new Error(
        'Cannot combine the task MCP configuration with OPENCODE_CONFIG_CONTENT',
      );
    }
  }
  const mcp = object(config.mcp ?? {}, 'OpenCode mcp');
  const servers = object(mcp.servers ?? {}, 'OpenCode mcp.servers');
  if (Object.hasOwn(mcp, 'arsi') || Object.hasOwn(servers, 'arsi'))
    throw new Error('OpenCode server name arsi is reserved for task tools');
  return {
    ...env,
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      ...config,
      mcp: {
        ...mcp,
        servers: {
          ...servers,
          arsi: { type: 'remote', ...endpoint, oauth: false, codemode: false },
        },
      },
    }),
  };
}

export async function runSession(options: {
  config: AgentOpenCodeConfig;
  env: NodeJS.ProcessEnv;
  request: AgentInput;
  retainSession: boolean;
  signal: AbortSignal;
  record: (event: AgentObservation) => void;
  launch: AgentProcessLauncher;
}): Promise<AgentOutput> {
  const { config, request, record } = options;
  const observe = observeNative(
    openCodeObservations(record),
    record,
    options.signal,
  );
  const args = [
    'run',
    '--standalone',
    '--format',
    'json',
    '--archived',
    // --session alone silently creates a blank session for an expired ID. A fork requires the recorded history.
    ...(request.sessionId ? ['--session', request.sessionId, '--fork'] : []),
    ...(config.options ?? []),
  ];
  const messages = new Map<string, string>();
  let sessionId: string | undefined;
  let finalMessage: string | undefined;
  let finalReason: string | undefined;
  await runNativeJsonProcess(
    config.executable ?? 'opencode',
    args,
    nativeTask(request),
    (line) => {
      let event: JsonObject;
      try {
        event = object(JSON.parse(line));
      } catch {
        throw new Error('OpenCode emitted invalid JSON protocol output.');
      }
      if (
        request.sessionId &&
        !sessionId &&
        event.type === 'error' &&
        event.sessionID === '' &&
        object(event.error).message === 'Session not found'
      )
        throw new AgentSessionUnavailableError(
          'OpenCode session is unavailable',
        );
      const part = event.part === undefined ? {} : object(event.part);
      const source =
        typeof event.sessionID === 'string' ? event.sessionID : sessionId;
      sessionId ??= source;
      const messageKey =
        typeof part.messageID === 'string'
          ? JSON.stringify([
              source === sessionId ? null : source,
              part.messageID,
            ])
          : undefined;
      if (
        event.type === 'text' &&
        messageKey &&
        typeof part.text === 'string'
      ) {
        messages.set(messageKey, (messages.get(messageKey) ?? '') + part.text);
      }
      observe(
        event,
        event.type === 'step_finish' && messageKey
          ? (messages.get(messageKey) ?? null)
          : null,
      );
      if (source !== sessionId) return;
      if (event.type === 'step_finish') {
        finalMessage = messageKey;
        finalReason = typeof part.reason === 'string' ? part.reason : undefined;
      } else if (event.type === 'error') {
        record({
          runId: 'main',
          ...(sessionId ? { native: { sessionId } } : {}),
          event: {
            type: 'run.finished',
            status: 'failed',
            nativeStatus: 'error',
          },
        });
        throw new Error('OpenCode execution failed');
      }
    },
    options.launch,
    {
      record,
      env: options.env,
    },
  );
  if (finalReason === 'length')
    throw new AgentOutputError(
      'OpenCode reached its output limit before completing its answer',
    );
  if (finalReason !== 'stop')
    throw new Error(
      'OpenCode returned no successfully completed final answer.',
    );
  return {
    text: finalMessage ? (messages.get(finalMessage) ?? '') : '',
    ...(options.retainSession && sessionId ? { sessionId } : {}),
  };
}
