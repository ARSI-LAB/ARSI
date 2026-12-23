import { usesDeclaredTools } from '../../shared/agent-delivery.js';
import { shouldRetainAgentSession } from '../shared/native-agent/session.js';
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
import { checkOpenCodeAgent } from './doctor.js';
import { withAgentToolServer } from '../shared/native-agent/tool-server.js';
import { argvOptionsSchema, type AgentOpenCodeConfig } from './schema.js';
import { addToolConfig, launchEnvironment, runSession } from './session.js';

export const createAgentOpenCode: OperationDefinition<
  AgentInput,
  AgentOutput,
  AgentOpenCodeConfig
>['create'] = async (config, ctx) => {
  ctx.event?.on('rsi/doctor', checkOpenCodeAgent);
  const operation: Operation<AgentInput, AgentOutput> = {
    async execute(request, context) {
      if (usesDeclaredTools(context))
        throw new Error(
          'OpenCode cannot restrict native tools to the declared task tools. Choose a different Agent binding for Memory.',
        );
      if (request.role !== undefined)
        throw new Error(
          'OpenCode role dispatch is not supported by this adapter; use native delegation',
        );
      const { args, diagnosticValues } = resolveNativeOptions(
        config.options,
        argvOptionsSchema,
        'agent.opencode config.options',
      );
      const options = nativeSessionOptions(
        args,
        'opencode',
        context,
        request.sessionId,
      );
      const continuingSession = options.some((option) =>
        /^(?:--(?:continue|session)(?:=|$)|-[^-][^=]*[cs]|-[cs])/.test(option),
      );
      if (
        request.capture &&
        (continuingSession ||
          options.some((option) =>
            /^(?:--(?:worktree|dir|attach)(?:=|$)|-[^-][^=]*w|-w)/.test(option),
          ))
      )
        throw new Error(
          'OpenCode workspace editing requires a fresh local session in the supplied directory',
        );
      return withAgentToolServer(request, context, (endpoint) => {
        const scope = context.extend({ agentProject: request.cwd });
        const env = launchEnvironment(request.cwd);
        return runSession({
          config: { ...config, options },
          env: endpoint ? addToolConfig(env, endpoint, request.tools!) : env,
          request,
          retainSession: shouldRetainAgentSession(request, context),
          signal: scope.signal,
          ...nativeDiagnostics(scope, diagnosticValues, endpoint),
        });
      });
    },
    async dispose() {},
  };
  return withAgentExecutionTimeout(operation, config.timeoutMs);
};
