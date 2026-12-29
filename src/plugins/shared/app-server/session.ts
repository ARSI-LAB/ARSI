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

import { watchdogAccess } from '../../../shared/agent-delivery.js';
import { shouldRetainAgentSession } from '../native-agent/session.js';
import { setTimeout as delay } from 'node:timers/promises';
import { observeNative } from '../native-agent/observe.js';
import { AgentSessionUnavailableError } from '../../../contracts/runtime/errors.js';
import { appServerObservations } from './observations.js';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { projectMarker, roleNamePattern } from '../agent-editing/project.js';
import type {
  AgentInput,
  AgentObservation,
  AgentOutput,
  AgentProcessLauncher,
  RuntimeContext,
  JsonValue,
} from '../../../contracts/index.js';
import { object, string } from '../../../shared/json.js';
import { isUnknownOutcome } from '../../../shared/errors.js';
import { type AppServerCommand, runAppServerProcess } from './process.js';
import { workspaceFailure, workspaceProbe } from './workspace-probe.js';

const backendNames = { 'agent.codex': 'Codex', 'agent.trae': 'TRAE CLI' };

function nativeError(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
  const error = object(value);
  const message = typeof error.message === 'string' ? error.message : '';
  const code =
    typeof error.code === 'string' || typeof error.code === 'number'
      ? ` [${error.code}]`
      : '';
  return message || code ? `: ${message}${code}` : '';
}

class RequestRejectedError extends Error {}

/** The CLI owns native tools and session history. ARSI validates task tools. */
export interface SessionOptions {
  backend: keyof typeof backendNames;
  command: AppServerCommand;
  directory: string;
  options: string[];
  request: AgentInput;
  context: RuntimeContext;
  signal: AbortSignal;
  record: (event: AgentObservation) => void;
  launch: AgentProcessLauncher;
  redact: (message: string) => string;
}
export async function runSession(
  options: SessionOptions,
): Promise<AgentOutput> {
  const { signal } = options;
  const backoffMs = [250, 500];
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    let submitted = false;
    try {
      const output = await runSessionAttempt(options, () => {
        submitted = true;
      });
      if (!output)
        throw new Error(
          `${backendNames[options.backend]} returned no completed turn`,
        );
      return output;
    } catch (error) {
      if (isUnknownOutcome(error)) throw error;
      signal.throwIfAborted();
      const wait = backoffMs[attempt];
      if (
        submitted ||
        error instanceof AgentSessionUnavailableError ||
        error instanceof RequestRejectedError ||
        !(error instanceof Error) ||
        ('code' in error &&
          ['ENOENT', 'EACCES', 'ENOEXEC', 'ENOTDIR'].includes(
            String(error.code),
          )) ||
        wait === undefined
      )
        throw error;
      options.record({
        runId: 'main',
        event: {
          type: 'startup.retrying',
          reason: `Retrying ${backendNames[options.backend]} startup before turn submission.`,
        },
      });
      await delay(wait, undefined, { signal });
    }
  }
}

/** Exercise editing permissions and file I/O without sending a model turn. */
export async function probeCodexWorkspace(
  options: Omit<SessionOptions, 'backend' | 'request' | 'record'>,
): Promise<void> {
  await runSessionAttempt({
    ...options,
    backend: 'agent.codex',
    request: { cwd: options.directory, message: '', capture: ['candidate'] },
    record() {},
  });
}

async function runSessionAttempt(
  options: SessionOptions,
  markSubmitted?: () => void,
): Promise<AgentOutput | undefined> {
  const { request, record, redact, backend } = options;
  const name = backendNames[backend];
  const trae = backend === 'agent.trae';
  const observations = appServerObservations(backend, record);
  const observe = observeNative(observations.observe, record, options.signal);
  let threadId = '';
  let probe: Awaited<ReturnType<typeof workspaceProbe>> | undefined;
  let workspaceVerified = false;
  let response = '';
  let provisional = false;
  let result: AgentOutput | undefined;
  const resumable = shouldRetainAgentSession(request, options.context);
  const dynamicTools = request.tools?.map((tool) => ({
    type: 'function',
    ...tool,
  }));
  const access =
    watchdogAccess in options.context
      ? options.context[watchdogAccess]
      : undefined;
  const editing = !trae && access === undefined && !!request.capture?.length;
  const launchConfig = [
    `project_root_markers=[${JSON.stringify(projectMarker)}]`,
  ];
  const agentsDir = join(
    options.directory,
    trae ? '.trae' : '.codex',
    'agents',
  );
  const roles = await readdir(agentsDir, { withFileTypes: true }).catch(
    (error: unknown) => {
      if (
        !(error instanceof Error) ||
        !('code' in error) ||
        error.code !== 'ENOENT'
      )
        throw error;
      return [];
    },
  );
  let hasRoles = false;
  for (const role of roles) {
    const name = role.name.slice(0, -5);
    if (
      role.isFile() &&
      role.name.endsWith('.toml') &&
      new RegExp(roleNamePattern).test(name)
    ) {
      hasRoles = true;
      launchConfig.push(
        `agents.${name}.config_file=${JSON.stringify(join(agentsDir, role.name))}`,
      );
    }
  }
  if (hasRoles) {
    launchConfig.push('agents.max_depth=1');
    if (!trae) launchConfig.push('features.multi_agent=true');
  }
  // TRAE 0.221 can still spawn grandchildren despite agents.max_depth.
  // Only the root can close them. Track this launch's own spawn notifications.
  const children = new Set<string>();
  const closing = new Set<string>();
  const unresolved = new Map<string, Set<string>>();
  const trackChild = (
    parent: JsonValue | undefined,
    child: JsonValue | undefined,
    send: (message: JsonValue) => void,
  ): void => {
    if (
      !threadId ||
      typeof parent !== 'string' ||
      !parent ||
      typeof child !== 'string' ||
      !child ||
      child === threadId ||
      child === parent
    )
      return;
    if (parent === threadId) {
      children.add(child);
      // A child's spawn can arrive before the root reports that child.
      for (const nested of unresolved.get(child) ?? [])
        trackChild(child, nested, send);
      unresolved.delete(child);
    } else if (!children.has(parent)) {
      const targets = unresolved.get(parent) ?? new Set<string>();
      targets.add(child);
      unresolved.set(parent, targets);
    } else if (!children.has(child) && !closing.has(child)) {
      closing.add(child);
      send({
        id: `close-${child}`,
        method: 'thread/agent/close',
        params: { threadId, targetAgentThreadId: child },
      });
    }
  };
  const activeItems = new Map<string, Set<string>>();
  await runAppServerProcess(
    options.command,
    backend,
    JSON.stringify({
      id: 1,
      method: 'initialize',
      params: {
        clientInfo: { name: 'arsi', version: '0.0.0' },
        capabilities: { experimentalApi: true },
      },
    }) + '\n',
    async (line, send) => {
      const message = object(JSON.parse(line));
      let trailing = false;
      if (
        trae &&
        (message.method === 'item/started' ||
          message.method === 'item/completed')
      ) {
        const params = object(message.params);
        const item = object(params.item);
        if (
          hasRoles &&
          item.type === 'collabAgentToolCall' &&
          item.tool === 'spawnAgent' &&
          Array.isArray(item.receiverThreadIds)
        )
          for (const child of item.receiverThreadIds)
            trackChild(item.senderThreadId, child, send);
        // Finishing an earlier tool does not move a phase-less answer back to commentary.
        if (typeof item.id === 'string' && item.type !== 'agentMessage') {
          const thread =
            typeof params.threadId === 'string' ? params.threadId : threadId;
          const active = activeItems.get(thread);
          if (message.method === 'item/started') {
            if (active) active.add(item.id);
            else activeItems.set(thread, new Set([item.id]));
          } else trailing = active?.delete(item.id) ?? false;
        }
      } else if (trae && hasRoles && message.method === 'thread/started') {
        const thread = object(message.params).thread;
        if (thread && typeof thread === 'object' && !Array.isArray(thread))
          trackChild(thread.parentThreadId, thread.id, send);
      }
      observe(message, threadId, trailing);
      if (
        request.sessionId &&
        !threadId &&
        message.method === undefined &&
        message.id === 2 &&
        message.error &&
        object(message.error).code === -32600 &&
        object(message.error).message ===
          'no rollout found for thread id ' + request.sessionId
      )
        throw new AgentSessionUnavailableError(
          `${name} session is unavailable`,
        );
      if (message.error) {
        if (!markSubmitted) {
          throw workspaceFailure(
            JSON.stringify(message.error),
            probe
              ? 'Codex rejected the sandboxed command/exec probe. Check CLI support and permissions.'
              : 'Codex could not initialize the editing session. Check the Codex home and configuration.',
          );
        }
        const reason = `${name} app-server request failed${redact(nativeError(message.error))}`;
        const code = object(message.error).code;
        if (code === -32600 || code === -32601 || code === -32602)
          throw new RequestRejectedError(reason);
        throw new Error(reason);
      }
      if (message.method === undefined && message.id === 1) {
        send({ method: 'initialized' });
        if (editing) {
          // Keep explicit read-only settings and native permission profiles.
          send({
            id: 4,
            method: 'config/read',
            params: { cwd: options.directory, includeLayers: false },
          });
          return;
        }
      }
      if (message.method === undefined && message.id === (editing ? 4 : 1)) {
        const config = editing
          ? object(object(message.result).config)
          : undefined;
        if (config?.sandbox_mode === 'read-only')
          throw new RequestRejectedError(
            'Codex file delivery requires a writable workspace; sandbox_mode is read-only.',
          );
        send({
          id: 2,
          method: request.sessionId ? 'thread/resume' : 'thread/start',
          params: {
            cwd: options.directory,
            ...(config && {
              approvalPolicy: 'never',
              ...(!config.default_permissions && {
                sandbox: 'workspace-write',
              }),
              ...(process.platform === 'win32' &&
                !config.default_permissions &&
                (!config.windows || object(config.windows).sandbox == null) && {
                  config: { 'windows.sandbox': 'unelevated' },
                }),
            }),
            ...(access === 'inspect' && { sandbox: 'read-only' }),
            ...(access === 'dangerous' && {
              approvalPolicy: 'never',
              sandbox: 'danger-full-access',
            }),
            ...(request.sessionId
              ? { threadId: request.sessionId }
              : {
                  ephemeral: !hasRoles && !resumable,
                  ...(dynamicTools?.length ? { dynamicTools } : {}),
                }),
          },
        });
      } else if (message.method === undefined && message.id === 2) {
        const configuration = object(message.result);
        if (
          editing &&
          (!configuration.sandbox ||
            object(configuration.sandbox).type !== 'workspaceWrite' ||
            configuration.approvalPolicy !== 'never')
        )
          throw new RequestRejectedError(
            'Codex did not confirm a non-interactive writable workspace. Check the native Codex sandbox settings.',
          );
        threadId = string(object(configuration.thread).id);
        if (!markSubmitted) {
          probe = await workspaceProbe(options.directory, configuration);
          send({ id: 5, method: 'command/exec', params: probe.params });
          return;
        }
        record({
          runId: 'main',
          native: { sessionId: threadId },
          event: {
            type: 'session.started',
            sessionId: threadId,
            ...(typeof configuration.model === 'string'
              ? { model: configuration.model }
              : {}),
          },
        });
        markSubmitted();
        record({
          runId: 'main',
          native: { sessionId: threadId },
          event: {
            type: 'task.submitted',
            text: request.message,
          },
        });
        send({
          id: 3,
          method: 'turn/start',
          params: {
            threadId,
            input: [{ type: 'text', text: request.message }],
            cwd: options.directory,
          },
        });
      } else if (probe && message.method === undefined && message.id === 5) {
        await probe.verify(message.result);
        workspaceVerified = true;
        return true;
      } else if (
        message.method === 'item/tool/call' &&
        message.id !== undefined
      ) {
        const params = object(message.params);
        let text: string;
        let success = false;
        try {
          if (
            !threadId ||
            params.threadId !== threadId ||
            params.namespace != null
          )
            throw new Error('Task tool call belongs to a different scope');
          const name = string(params.tool);
          const value = await options.context.callAgentTool(
            name,
            object(params.arguments),
          );
          text = typeof value === 'string' ? value : JSON.stringify(value);
          success = true;
        } catch (error) {
          options.signal.throwIfAborted();
          text = error instanceof Error ? error.message : String(error);
        }
        send({
          id: message.id,
          result: { success, contentItems: [{ type: 'inputText', text }] },
        });
      } else if (
        message.method === 'item/completed' ||
        (provisional && message.method === 'item/started')
      ) {
        const params = object(message.params);
        const item = object(params.item);
        if (typeof params.threadId === 'string' && params.threadId !== threadId)
          return;
        // A later item makes an unphased TRAE message a progress update.
        if (provisional && !trailing) {
          response = '';
          provisional = false;
        }
        if (message.method === 'item/started') return;
        if (
          item.type === 'agentMessage' &&
          item.phase !== 'commentary' &&
          !(trae && item.phase === 'partial_answer')
        ) {
          if (typeof item.text !== 'string')
            throw new Error(`Invalid ${name} agent message`);
          response = item.text;
          provisional = trae && item.phase == null;
        }
      } else if (message.method === 'turn/completed') {
        const params = object(message.params);
        if (typeof params.threadId === 'string' && params.threadId !== threadId)
          return;
        const turn = object(params.turn);
        if (turn.status !== 'completed')
          throw new Error(
            `${name} turn ${string(turn.status)}${redact(nativeError(turn.error))}`,
          );
        result = {
          text: response,
          ...(resumable ? { sessionId: threadId } : {}),
        };
        return true;
      } else if (message.method && message.id !== undefined) {
        throw new Error(
          `${name} requires interactive input or approval (${string(message.method)}); this non-interactive Agent call cannot answer it`,
        );
      }
    },
    options.launch,
    launchConfig,
    options.options,
  ).finally(observations.flush);
  if (!markSubmitted && !workspaceVerified)
    throw new Error('Codex did not complete the sandboxed workspace check.');
  return result;
}
