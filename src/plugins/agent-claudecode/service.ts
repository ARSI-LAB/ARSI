import { usesDeclaredTools } from '../../shared/agent-delivery.js';
import { shouldRetainAgentSession } from '../shared/native-agent/session.js';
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
import {
  resolveNativeOptions,
  nativeSessionOptions,
} from '../shared/native-agent/options.js';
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
      const { args, diagnosticValues } = resolveNativeOptions(
        config.options,
        configSchema.properties.options,
        'agent.claudecode config.options',
      );
      const options = nativeSessionOptions(
        args,
        'claude',
        context,
        request.sessionId,
      );
      if (
        (request.capture || usesDeclaredTools(context)) &&
        options.some((option) =>
          /^(?:--(?:worktree|continue|resume|from-pr|bg|background|remote|cloud|environment|teleport)(?:=|$)|-[crw])/.test(
            option,
          ),
        )
      )
        throw new Error(
          'Claude Code workspace editing requires a fresh local session in the supplied directory',
        );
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
            taskOptions = [
              ...(usesDeclaredTools(context)
                ? ['--strict-mcp-config', '--tools', '']
                : []),
              '--mcp-config',
              path,
              '--allowedTools',
              ...request.tools!.map((tool) => 'mcp__arsi__' + tool.name),
            ];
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
