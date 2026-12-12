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

/** Retain native provider settings and scope plugin exclusions to this task. */
export function launchEnvironment(
  directory: string,
  disabledPlugins: readonly string[] = [],
): NodeJS.ProcessEnv {
  const env = { ...process.env, PWD: directory };
  if (!disabledPlugins.length) return env;
  const config = readNativeConfig(env);
  const plugins = config.plugins ?? [];
  if (!Array.isArray(plugins))
    throw new Error('OpenCode plugins must be an array');
  return {
    ...env,
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      ...config,
      plugins: [...plugins, ...disabledPlugins.map((id) => '-' + id)],
    }),
  };
}

function readNativeConfig(env: NodeJS.ProcessEnv): JsonObject {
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
        'Cannot combine task settings with OPENCODE_CONFIG_CONTENT',
      );
    }
  }
  return config;
}

export function addToolConfig(
  env: NodeJS.ProcessEnv,
  endpoint: import('../shared/native-agent/tool-server.js').AgentToolEndpoint,
  tools: NonNullable<AgentInput['tools']>,
): NodeJS.ProcessEnv {
  const config = readNativeConfig(env);
  const mcp = object(config.mcp ?? {}, 'OpenCode mcp');
  const servers = object(mcp.servers ?? {}, 'OpenCode mcp.servers');
  if (Object.hasOwn(mcp, 'arsi') || Object.hasOwn(servers, 'arsi'))
    throw new Error('OpenCode server name arsi is reserved for task tools');
  const permissions = config.permissions ?? [];
  if (!Array.isArray(permissions))
    throw new Error('OpenCode permissions must be an array');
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
      permissions: [
        ...permissions,
        ...tools.map((tool) => ({
          action: 'arsi_' + tool.name,
          resource: '*',
          effect: 'allow',
        })),
      ],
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
    request.message,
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
