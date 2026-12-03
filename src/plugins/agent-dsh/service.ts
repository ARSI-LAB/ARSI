import { prepareNativeOutputProject } from '../shared/native-agent/output-project.js';
import { withAgentExecutionTimeout } from '../shared/agent-timeout.js';
import { nativeDiagnostics } from '../shared/native-agent/diagnostics.js';
import { observeNative } from '../shared/native-agent/observe.js';
import { resolveNativeOptions } from '../shared/native-agent/options.js';
import { parseAgentResult } from '../shared/native-agent/result.js';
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
      const { args: options, diagnosticValues } = resolveNativeOptions(
        config.options,
        configSchema.properties.options,
        'agent.dsh config.options',
      );
      const { outputSchema } = request;
      if (
        request.capture &&
        options.some((option) =>
          /^--(?:session-id|resume|continue)(?:=|$)/.test(option),
        )
      )
        throw new Error('DSH workspace editing requires a new session');
      const { directory, instructionBytes } = outputSchema
        ? await prepareNativeOutputProject(
            { ...request, outputSchema },
            context,
          )
        : { directory: request.cwd, instructionBytes: 0 };
      const scope = context.extend({ agentProject: directory });
      const { launch, record, redact } = nativeDiagnostics(
        scope,
        diagnosticValues,
      );
      const patch = join(context.directory, 'dsh-launch.json');
      await writeFile(
        patch,
        JSON.stringify([
          ...['credentials', 'authorization', 'deepseek-account'].map((id) => ({
            id,
            disabled: false,
          })),
          {
            id: 'agent-instructions',
            disabled: false,
            config: {
              maxBytes: 65536 + instructionBytes,
              maxSourceBytes: 1048576 + instructionBytes,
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
          options,
          patch,
          request.message,
          (line) => {
            const event = object(JSON.parse(line));
            observe(event);
            if (event.type === 'session') {
              if (sessionId !== undefined)
                throw new Error('DSH emitted duplicate session events');
              sessionId = string(event.sessionId);
            } else if (event.type === 'error') {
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
              finalText =
                outputSchema === undefined && typeof event.text === 'string'
                  ? event.text
                  : string(event.text);
            }
          },
          launch,
          { record, outputSchema },
        );
        if (finalText === undefined)
          throw new Error('DSH returned no final result');
        return outputSchema ? parseAgentResult(finalText) : { text: finalText };
      } finally {
        await rm(patch, { force: true });
      }
    },
    async dispose() {},
  };
  return withAgentExecutionTimeout(operation, config.timeoutMs);
};
