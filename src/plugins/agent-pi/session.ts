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
  availableAgentTools,
  watchdogAccess,
} from '../../shared/agent-delivery.js';
import { memoryInstructions } from '../../shared/agent-memory.js';
import { shouldRetainAgentSession } from '../shared/native-agent/session.js';
import { observeNative } from '../shared/native-agent/observe.js';
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
} from 'node:fs/promises';
import { join } from 'node:path';
import type {
  AgentInput,
  AgentOutput,
  RuntimeContext,
} from '../../contracts/index.js';
import { object } from '../../shared/json.js';
import { AgentSessionUnavailableError } from '../../contracts/runtime/errors.js';
import { createProjectSubagentTool, readProjectRole } from './subagent.js';
import { piObservations } from './observations.js';
import { projectTools } from './project-tools.js';
import { configDefaults, type AgentPiConfig } from './schema.js';

/** Resolve only for execution; persisted config keeps environment references. */
export function resolveModelConfig(
  config: AgentPiConfig,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): { model: string; base_url: string; api_key: string } {
  const resolve = (field: 'model' | 'base_url' | 'api_key'): string => {
    const value = (config[field] ?? configDefaults[field]).replace(
      /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g,
      (_match, name: string) => {
        const replacement = environment[name];
        if (replacement === undefined)
          throw new Error(
            `agent.pi ${field} references missing environment variable ${name}`,
          );
        return replacement;
      },
    );
    if (!value.trim())
      throw new Error(`agent.pi ${field} resolved to an empty value`);
    return value;
  };
  return {
    model: resolve('model'),
    base_url: resolve('base_url'),
    api_key: resolve('api_key'),
  };
}
export type PiTask = AgentInput & {
  cwd: string;
  role?: string;
  runId: string;
  parentRunId: string | null;
};
export async function createPiSession(
  config: AgentPiConfig,
  delegate: (
    role: string,
    goal: string,
    parent: PiTask,
    signal: AbortSignal,
  ) => Promise<AgentOutput>,
): Promise<{
  execute(request: PiTask, context: RuntimeContext): Promise<AgentOutput>;
  dispose(): Promise<void>;
}> {
  const {
    contextWindow = configDefaults.contextWindow,
    thinkingLevel = configDefaults.thinkingLevel,
    retries = configDefaults.retries,
    retryBaseDelayMs = configDefaults.retryBaseDelayMs,
  } = config;
  return {
    async execute(request, context) {
      const {
        model: modelName,
        base_url: endpoint,
        api_key: apiKey,
      } = resolveModelConfig(config);
      const signal = context.signal;
      signal.throwIfAborted();
      await mkdir(context.directory, { recursive: true });
      let directory: string | undefined;
      let session:
        | Awaited<ReturnType<typeof createAgentSession>>['session']
        | undefined;
      let unsubscribe: (() => void) | undefined;
      const publish = (
        event: import('../../contracts/index.js').AgentObservation,
      ): void => {
        context.event.emit('rsi/agent-observation', event);
      };
      publish({
        runId: request.runId,
        event: {
          type: 'run.started',
          backend: 'agent.pi',
          parentRunId: request.parentRunId,
          ...(request.role ? { role: request.role } : {}),
        },
      });
      const observations = piObservations(publish, request.runId);
      const observe = observeNative(observations.observe, publish, signal);
      const finishMessage = observeNative(
        observations.finishMessage,
        publish,
        signal,
      );
      try {
        directory = await mkdtemp(join(context.directory, 'pi-'));
        signal.throwIfAborted();
        const runtime = await ModelRuntime.create({
          authPath: join(directory, 'auth.json'),
          modelsPath: null,
          modelsStorePath: join(directory, 'models.json'),
          allowModelNetwork: false,
          refreshOnCreate: false,
          signal,
        });
        runtime.registerProvider('rsi', {
          api: 'openai-completions',
          apiKey: 'rsi-runtime-credential',
          baseUrl: endpoint,
          models: [
            {
              id: modelName,
              name: modelName,
              reasoning: thinkingLevel !== 'off',
              thinkingLevelMap: { xhigh: 'xhigh' },
              input: ['text'],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow,
              maxTokens: config.maxTokens ?? contextWindow,
            },
          ],
        });
        const model = runtime.getModel('rsi', modelName);
        if (!model) throw new Error('Configured Pi model unavailable');
        const settingsManager = SettingsManager.inMemory({
          cacheWarming: 'off',
          compaction: {
            enabled: true,
            ...config.settings?.compaction,
            ...(config.maxTokens === undefined
              ? {}
              : { reserveTokens: config.maxTokens }),
          },
          retry: {
            enabled: retries > 0,
            maxRetries: retries,
            baseDelayMs: retryBaseDelayMs,
            provider: { maxRetries: 0 },
          },
        });
        const cwd = await realpath(request.cwd);
        const agentDir = join(directory, 'agent');
        const path = join(cwd, 'AGENTS.md');
        const skills = join(cwd, '.agents', 'skills');
        const agentsFiles = [{ path, content: await readFile(path, 'utf8') }];
        if (request.role !== undefined)
          agentsFiles.push(await readProjectRole(cwd, request.role));
        const hasSkills = await lstat(skills).then(
          (stat) => stat.isDirectory(),
          () => false,
        );
        const resourceLoader = new DefaultResourceLoader({
          cwd,
          agentDir,
          settingsManager,
          noExtensions: true,
          noSkills: true,
          noContextFiles: true,
          noPromptTemplates: true,
          noThemes: true,
          additionalSkillPaths: hasSkills ? [skills] : [],
          agentsFilesOverride: () => ({ agentsFiles }),
          ...(config.textOnly
            ? {
                systemPrompt:
                  'You are a text-only editor. All input is in the user message. You have no tools, workspace access or network. Return the requested JSON object as plain text. Do not emit tool calls or markup.',
              }
            : {}),
          appendSystemPrompt: request.memory
            ? [memoryInstructions(request.memory)]
            : [],
        });
        await resourceLoader.reload();
        if (config.textOnly && (request.role || request.tools?.length))
          throw new Error('Text-only workers reject delegated tools');
        const inspect =
          watchdogAccess in context && context[watchdogAccess] === 'inspect';
        const tools = config.textOnly || inspect ? [] : projectTools(cwd);
        if (!config.textOnly && !inspect && request.role === undefined) {
          const tool = await createProjectSubagentTool(
            cwd,
            (role, goal, toolSignal) =>
              delegate(
                role,
                goal,
                request,
                toolSignal ? AbortSignal.any([signal, toolSignal]) : signal,
              ),
          );
          if (tool) tools.push(tool);
        }
        for (const { name, description, inputSchema } of request.tools ?? []) {
          if (tools.some((tool) => tool.name === name))
            throw new Error(
              `Agent tool name conflicts with a Pi tool: ${name}`,
            );
          tools.push({
            name,
            label: name,
            description,
            parameters: inputSchema,
            async execute(_id, input, toolSignal) {
              toolSignal?.throwIfAborted();
              const result = await context.callAgentTool(name, object(input));
              return {
                content: [
                  {
                    type: 'text',
                    text:
                      typeof result === 'string'
                        ? result
                        : JSON.stringify(result),
                  },
                ],
                details: {},
              };
            },
          });
        }
        const resumable =
          request.parentRunId === null &&
          shouldRetainAgentSession(request, context);
        const sessions = join(
          context.agentSessionDirectory ?? context.directory,
          'pi-sessions',
        );
        let sessionManager: SessionManager;
        if (request.sessionId) {
          const file = SessionManager.findById(
            cwd,
            request.sessionId,
            sessions,
          );
          if (!file)
            throw new AgentSessionUnavailableError('Pi session is unavailable');
          sessionManager = SessionManager.open(file, sessions);
        } else {
          sessionManager = resumable
            ? SessionManager.create(cwd, sessions)
            : SessionManager.inMemory(cwd);
        }
        ({ session } = await createAgentSession({
          cwd,
          agentDir,
          model,
          modelRuntime: runtime,
          thinkingLevel,
          ...(config.textOnly
            ? { noTools: 'all' as const }
            : inspect
              ? { tools: ['read'] }
              : {}),
          customTools: tools,
          resourceLoader,
          sessionManager,
          settingsManager,
        }));
        let message:
          | Extract<(typeof session.messages)[number], { role: 'assistant' }>
          | undefined;
        unsubscribe = session.subscribe((event) => {
          if (
            event.type === 'message_end' &&
            event.message.role === 'assistant'
          ) {
            // Compaction can replace the session history before waitForIdle resolves.
            message = event.message;
            observe(event);
          } else if (
            event.type === 'tool_execution_start' ||
            event.type === 'tool_execution_end'
          )
            observe(event);
        });
        const original = session.agent.streamFunction;
        session.agent.streamFunction = async (m, c, o) => {
          signal.throwIfAborted();
          const controller = new AbortController();
          const requestSignal = AbortSignal.any([
            signal,
            ...(o?.signal ? [o.signal] : []),
            controller.signal,
          ]);
          const timer =
            config.timeoutMs === undefined
              ? undefined
              : setTimeout(
                  () =>
                    controller.abort(
                      new DOMException(
                        'Agent model request timed out',
                        'TimeoutError',
                      ),
                    ),
                  config.timeoutMs,
                );
          timer?.unref();
          const release = (): void => {
            clearTimeout(timer);
            requestSignal.removeEventListener('abort', release);
          };
          requestSignal.addEventListener('abort', release, { once: true });
          try {
            // Pi keeps declarations in the transcript. Filter the request copy
            // without modifying the retained session or earlier tool results.
            const transcript = request.tools?.length
              ? {
                  ...c,
                  messages: c.messages.map((entry) =>
                    entry.role === 'system' && entry.toolsAdded
                      ? {
                          ...entry,
                          toolsAdded: availableAgentTools(
                            context,
                            entry.toolsAdded,
                          ),
                        }
                      : entry,
                  ),
                }
              : c;
            const stream = await original(m, transcript, {
              ...o,
              signal: requestSignal,
              apiKey,
              maxTokens: config.maxTokens,
              maxRetries: 0,
              timeoutMs: config.timeoutMs,
              onPayload:
                config.maxTokens === undefined
                  ? async (payload, model) => {
                      const configured =
                        (await o?.onPayload?.(payload, model)) ?? payload;
                      // Pi's simple stream adds a model-based default to the wire request.
                      if (configured === null || typeof configured !== 'object')
                        return configured;
                      const body = { ...configured };
                      Reflect.deleteProperty(body, 'max_tokens');
                      Reflect.deleteProperty(body, 'max_completion_tokens');
                      return body;
                    }
                  : o?.onPayload,
            });
            const summaryRequest = session?.isCompacting;
            const checked = stream.result().then((message) => {
              release();
              const error = message.errorMessage;
              const status = Number(/^(\d{3})\b/.exec(error ?? '')?.[1]);
              // Pi classifies transient errors by provider text, including during compaction.
              if (status === 408)
                message.errorMessage = 'Request Timeout: ' + error;
              const permanent =
                status >= 400 &&
                status < 500 &&
                status !== 408 &&
                status !== 429;
              if (permanent && summaryRequest) return new Error(error);
              if (requestSignal.aborted || permanent)
                session?.setAutoRetryEnabled(false);
            }, release);
            if (summaryRequest) {
              // Summarization consumes only the final response and snapshots its own retry policy.
              const failure = await checked;
              if (failure) throw failure;
            }
            return stream;
          } catch (error) {
            release();
            throw error;
          }
        };
        const cancel = () => {
          void session?.abort();
        };
        signal.addEventListener('abort', cancel, { once: true });
        try {
          publish({
            runId: request.runId,
            event: {
              type: 'task.submitted',
              text: request.message,
            },
          });
          await session.prompt(request.message, {
            expandPromptTemplates: false,
          });
          await session.waitForIdle();
          signal.throwIfAborted();
          if (!message)
            throw new Error('Pi returned no final assistant message');
          if (
            message.stopReason === 'error' ||
            message.stopReason === 'aborted'
          )
            throw new Error(
              message.errorMessage ?? `Agent response ${message.stopReason}`,
            );
          if (message.stopReason !== 'stop')
            throw new Error(`Pi task did not complete (${message.stopReason})`);
          const response = message.content
            .filter((item) => item.type === 'text')
            .map((item) => item.text)
            .join('');
          const result = {
            text: response,
            ...(resumable ? { sessionId: sessionManager.getSessionId() } : {}),
          };
          finishMessage(response);
          publish({
            runId: request.runId,
            event: {
              type: 'run.finished',
              status: 'completed',
              nativeStatus: message.stopReason,
            },
          });
          return result;
        } finally {
          signal.removeEventListener('abort', cancel);
        }
      } catch (error) {
        const cause = signal.aborted ? signal.reason : error;
        const message = cause instanceof Error ? cause.message : String(cause);
        publish({
          runId: request.runId,
          event: {
            type: 'run.finished',
            status: signal.aborted ? 'cancelled' : 'failed',
            error: message,
          },
        });
        throw cause;
      } finally {
        unsubscribe?.();
        try {
          await session?.abort();
        } finally {
          try {
            session?.dispose();
          } finally {
            if (directory)
              await rm(directory, { recursive: true, force: true });
          }
        }
      }
    },
    async dispose() {},
  };
}
