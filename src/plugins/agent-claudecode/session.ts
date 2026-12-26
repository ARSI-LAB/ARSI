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
import { claudeObservations } from './observations.js';
import type {
  AgentObservation,
  AgentProcessLauncher,
} from '../../contracts/index.js';
import type { AgentInput, AgentOutput } from '../../contracts/index.js';
import {
  AgentOutputError,
  AgentSessionUnavailableError,
} from '../../contracts/runtime/errors.js';
import { object } from '../../shared/json.js';
import type { AgentClaudeCodeConfig } from './schema.js';
import { runNativeJsonProcess as runClaudeProcess } from '../shared/native-agent/json-process.js';

/** Native CLI owns model access, tools, session persistence and retries. */
export async function runSession(options: {
  config: AgentClaudeCodeConfig;
  request: AgentInput;
  retainSession: boolean;
  signal: AbortSignal;
  record: (event: AgentObservation) => void;
  launch: AgentProcessLauncher;
  redact: (message: string) => string;
}): Promise<AgentOutput> {
  const { config, request, record, redact } = options;
  const observe = observeNative(
    claudeObservations(record),
    record,
    options.signal,
  );
  let result: AgentOutput | undefined;
  let completed = false;
  let sessionStarted = false;
  // Keep the native client's tool permissions and model settings.
  const args = [
    '-p',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    ...(request.sessionId
      ? ['--resume', request.sessionId]
      : options.retainSession
        ? []
        : ['--no-session-persistence']),
    '--forward-subagent-text',
    ...(config.options ?? []),
  ];
  // Submit the fully composed user message without native slash-command routing.
  const frame = JSON.stringify({
    type: 'user',
    message: { role: 'user', content: nativeTask(request) },
    parent_tool_use_id: null,
    session_id: 'default',
    client_composed: true,
  });
  await runClaudeProcess(
    config.executable ?? 'claude',
    args,
    frame + '\n',
    (line) => {
      const event = object(JSON.parse(line));
      observe(event);
      if (
        (event.type === 'system' && event.subtype === 'init') ||
        event.type === 'assistant'
      )
        sessionStarted = true;
      if (event.type === 'result' && event.parent_tool_use_id == null) {
        if (completed)
          throw new Error('Claude Code returned multiple terminal results');
        completed = true;
        if (
          Array.isArray(event.permission_denials) &&
          event.permission_denials.length
        )
          throw new Error(
            'Claude Code requires permission for a denied tool; this non-interactive Agent call cannot approve it',
          );
        if (
          request.sessionId &&
          !sessionStarted &&
          event.session_id === request.sessionId &&
          event.subtype === 'error_during_execution' &&
          event.is_error === true &&
          Array.isArray(event.errors) &&
          event.errors.length === 1 &&
          event.errors[0] ===
            'No conversation found with session ID: ' + request.sessionId
        )
          throw new AgentSessionUnavailableError(
            'Claude Code session is unavailable',
          );
        if (event.is_error !== false || event.subtype !== 'success')
          throw new Error(
            `Claude Code task failed (${typeof event.subtype === 'string' ? redact(event.subtype) : 'unknown status'})`,
          );
        if (typeof event.result !== 'string')
          throw new AgentOutputError('Claude Code result must contain text');
        result = {
          text: event.result,
          ...(options.retainSession && typeof event.session_id === 'string'
            ? { sessionId: event.session_id }
            : {}),
        };
      }
    },
    options.launch,
    {
      record,
      taskMessage: nativeTask(request),
    },
  );
  if (!result) throw new Error('Claude Code returned no terminal result');
  return result;
}
