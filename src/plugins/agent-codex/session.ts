import { shouldRetainAgentSession } from '../shared/native-agent/session.js';
import { setTimeout as delay } from 'node:timers/promises';
import { observeNative } from '../shared/native-agent/observe.js';
import { AgentSessionUnavailableError } from '../../contracts/runtime/errors.js';
import { codexObservations } from './observations.js';
import type {
  AgentObservation,
  AgentProcessLauncher,
} from '../../contracts/index.js';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  projectMarker,
  roleNamePattern,
} from '../shared/agent-editing/project.js';
import type {
  AgentInput,
  AgentOutput,
  RuntimeContext,
  JsonObject,
  JsonValue,
} from '../../contracts/index.js';
import { object, string } from '../../shared/json.js';
import { isUnknownOutcome } from '../../shared/errors.js';
import { runCodexProcess } from './process.js';
import { codexToolSchema } from './tool-schema.js';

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

class CodexRequestRejectedError extends Error {}

/** Codex owns native tools, configuration and recovery. */
interface SessionOptions {
  command: { executable: string; args: string[] };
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
      return await runSessionAttempt(options, () => {
        submitted = true;
      });
    } catch (error) {
      if (isUnknownOutcome(error)) throw error;
      signal.throwIfAborted();
      const wait = backoffMs[attempt];
      if (
        submitted ||
        error instanceof AgentSessionUnavailableError ||
        error instanceof CodexRequestRejectedError ||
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
          reason: 'Retrying Codex startup before turn submission.',
        },
      });
      await delay(wait, undefined, { signal });
    }
  }
}

async function runSessionAttempt(
  options: SessionOptions,
  markSubmitted: () => void,
): Promise<AgentOutput> {
  const { request, record, redact } = options;
  const observe = observeNative(
    codexObservations(record),
    record,
    options.signal,
  );
  let threadId = '';
  let response = '';
  let result: AgentOutput | undefined;
  const resumable = shouldRetainAgentSession(request, options.context);
  const wrappedTools = new Set<string>();
  const dynamicTools = request.tools?.map((tool) => {
    const { schema, wrapped } = codexToolSchema(tool.inputSchema);
    if (wrapped) wrappedTools.add(tool.name);
    return { type: 'function', ...tool, inputSchema: schema };
  });
  const platform = process.platform;
  const launchConfig = [
    'approval_policy="never"',
    `project_root_markers=[${JSON.stringify(projectMarker)}]`,
  ];
  if (platform === 'win32')
    launchConfig.push('sandbox_workspace_write.network_access=true');
  const startThread = (
    send: (message: JsonValue) => void,
    policy: JsonObject,
  ): void => {
    send({
      id: 2,
      method: request.sessionId ? 'thread/resume' : 'thread/start',
      params: {
        cwd: options.directory,
        ...(request.sessionId
          ? { threadId: request.sessionId }
          : {
              ephemeral: !hasRoles && !resumable,
              ...(dynamicTools?.length ? { dynamicTools } : {}),
            }),
        ...policy,
      },
    });
  };
  const agentsDir = join(options.directory, '.codex', 'agents');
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
  if (hasRoles)
    launchConfig.push('agents.max_depth=1', 'features.multi_agent=true');
  await runCodexProcess(
    options.command,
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
      observe(message, threadId);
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
        throw new AgentSessionUnavailableError('Codex session is unavailable');
      if (message.error) {
        const reason = `Codex app-server request failed${redact(nativeError(message.error))}`;
        const code = object(message.error).code;
        if (code === -32600 || code === -32601 || code === -32602)
          throw new CodexRequestRejectedError(reason);
        throw new Error(reason);
      }
      if (message.method === undefined && message.id === 1) {
        send({ method: 'initialized' });
        if (platform === 'win32') {
          send({
            id: 4,
            method: 'config/read',
            params: { cwd: options.directory },
          });
        } else {
          startThread(send, {});
        }
      } else if (
        platform === 'win32' &&
        message.method === undefined &&
        message.id === 4
      ) {
        const configRead = object(message.result, 'Codex config/read');
        const config = object(configRead.config, 'Codex config');
        const origins = object(configRead.origins, 'Codex config origins');
        const windows =
          config.windows == null
            ? {}
            : object(config.windows, 'Codex Windows config');
        if (
          windows.sandbox === 'elevated' ||
          windows.sandbox === 'unelevated'
        ) {
          startThread(send, { sandbox: 'workspace-write' });
        } else if (
          windows.sandbox == null &&
          !Object.hasOwn(origins, 'windows.sandbox')
        ) {
          startThread(send, { sandbox: 'danger-full-access' });
        } else {
          throw new Error(
            'Cannot determine the configured Windows Codex sandbox',
          );
        }
      } else if (message.method === undefined && message.id === 2) {
        const configuration = object(message.result);
        threadId = string(object(configuration.thread).id);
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
      } else if (
        message.method === 'item/tool/call' &&
        message.id !== undefined
      ) {
        const params = object(message.params);
        let text: string;
        let success = false;
        try {
          if (params.threadId !== threadId || params.namespace != null)
            throw new Error('Task tool call belongs to a different scope');
          const name = string(params.tool);
          let input = object(params.arguments);
          if (wrappedTools.has(name)) {
            if (
              Object.keys(input).length !== 1 ||
              !Object.hasOwn(input, 'result')
            )
              throw new Error(
                'Codex tool arguments must contain only the result field',
              );
            input = object(input.result, 'Codex tool result');
          }
          const value = await options.context.callAgentTool(name, input);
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
      } else if (message.method === 'item/completed') {
        const params = object(message.params);
        if (typeof params.threadId === 'string' && params.threadId !== threadId)
          return;
        const item = object(params.item);
        if (item.type === 'agentMessage' && item.phase !== 'commentary') {
          if (typeof item.text !== 'string')
            throw new Error('Invalid Codex agent message');
          response = item.text;
        }
      } else if (message.method === 'turn/completed') {
        const params = object(message.params);
        if (typeof params.threadId === 'string' && params.threadId !== threadId)
          return;
        const turn = object(params.turn);
        if (turn.status !== 'completed')
          throw new Error(
            `Codex turn ${string(turn.status)}${redact(nativeError(turn.error))}`,
          );
        result = {
          text: response,
          ...(resumable ? { sessionId: threadId } : {}),
        };
        return true;
      } else if (message.method && message.id !== undefined) {
        throw new Error(
          `Codex requires interactive input or approval (${string(message.method)}); this non-interactive Agent call cannot answer it`,
        );
      }
    },
    options.launch,
    launchConfig,
    options.options,
  );
  if (!result) throw new Error('Codex returned no completed turn');
  return result;
}
