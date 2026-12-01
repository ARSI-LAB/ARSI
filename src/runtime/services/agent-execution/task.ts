import type {
  AgentObservation,
  EventPipeline,
  JsonObject,
  Operation,
} from '../../../contracts/index.js';
import {
  AgentOutputError,
  isAgentOutputError,
} from '../../../contracts/runtime/errors.js';
import {
  agentContract,
  type AgentInput,
} from '../../../contracts/plugin-types/agent.js';
import { agentObservationSchema } from '../../../contracts/models/agent-record.js';
import {
  parseConfig,
  validate,
  validateSchemaDefinition,
} from '../../../shared/schema.js';
import { digest, object } from '../../../shared/json.js';
import { FileAgentRecorder } from '../../storage/agent-records.js';
import { normalizeAgentOutput } from './output-normalization.js';
import { agentProgress } from './progress.js';

/** Installed by the registry for every Agent. Plugins need only execute/dispose. */
export function managedAgentOperation(operation: Operation): Operation {
  const active = new Map<AbortController, Promise<JsonObject>>();
  return {
    async execute(input, context) {
      const request = parseConfig<AgentInput>(
        agentContract.input_schema,
        input,
        'Agent input',
      );
      validateSchemaDefinition(request.outputSchema, 'Agent outputSchema');
      context.signal.throwIfAborted();
      const directory = request.cwd;
      const controller = new AbortController();
      const signal = AbortSignal.any([context.signal, controller.signal]);
      const execution = (async (): Promise<JsonObject> => {
        let recorder: FileAgentRecorder | undefined;
        let recordingFailed = false;
        try {
          recorder = new FileAgentRecorder(context.directory);
        } catch {
          recordingFailed = true;
        }
        const record = (observation: AgentObservation): void => {
          if (recordingFailed || !recorder) return;
          try {
            recorder.record(observation);
          } catch {
            // Optional observation must never cancel or change the Agent result.
            recordingFailed = true;
          }
        };
        // Native detail is optional call-local telemetry. The framework still records
        // details when available; the Manager receipt owns input, result and status.
        let reportProgress = agentProgress(context);
        const emit = ((
          ...args: Parameters<EventPipeline['emit']>
        ): ReturnType<EventPipeline['emit']> => {
          const index = typeof args[0] === 'string' ? 0 : 1;
          if (args[index] === 'rsi/agent-observation') {
            let observation: AgentObservation;
            try {
              observation = parseConfig<AgentObservation>(
                agentObservationSchema,
                args[index + 1],
                'Agent observation',
              );
            } catch (error) {
              record({
                runId: 'main',
                event: {
                  type: 'observation.gap',
                  reason:
                    error instanceof Error ? error.message : String(error),
                },
              });
              return;
            }
            record(observation);
            if (!signal.aborted) {
              try {
                reportProgress?.(observation);
              } catch {
                // Presentation cannot change the Agent result.
                reportProgress = undefined;
              }
            }
            return;
          }
          return Reflect.apply(context.event.emit, context.event, args);
        }) as EventPipeline['emit'];
        const scope = context.extend({
          agentProject: directory,
          signal,
          event: { ...context.event, emit },
        });
        try {
          let output: unknown;
          try {
            output = await operation.execute(input, scope);
          } catch (error) {
            if (!isAgentOutputError(error)) throw error;
            const source = outputErrorSource(error);
            const detail =
              error instanceof Error ? error.message : String(error);
            record({
              runId: 'main',
              event: {
                type: 'output.rejected',
                error: detail.slice(0, 2000),
                ...source,
              },
            });
            if (error instanceof AgentOutputError) throw error;
            throw new AgentOutputError(detail, {
              cause: error,
              ...source,
            });
          }
          signal.throwIfAborted();
          let result: JsonObject;
          try {
            const normalized = normalizeAgentOutput(
              output,
              request.outputSchema,
            );
            if (normalized.normalization) {
              record({
                runId: 'main',
                event: {
                  type: 'output.normalized',
                  ...normalized.normalization,
                },
              });
            }
            validate(request.outputSchema, normalized.output, 'Agent output');
            result = object(normalized.output);
          } catch (error) {
            const source = diagnosticSource(output);
            const detail =
              error instanceof Error ? error.message : String(error);
            record({
              runId: 'main',
              event: {
                type: 'output.rejected',
                error: detail.slice(0, 2000),
                ...source,
              },
            });
            throw new AgentOutputError(
              `${detail}; response keys: ${source.sourceKeys.join(', ') || '(none)'}; digest: ${source.sourceDigest ?? '(unavailable)'}`,
              { cause: error },
            );
          }
          return result;
        } finally {
          reportProgress = undefined;
          try {
            await recorder?.close(!recordingFailed);
          } catch {
            // Closing optional telemetry cannot replace execution or cancellation.
          }
        }
      })();
      active.set(controller, execution);
      try {
        return await execution;
      } finally {
        active.delete(controller);
      }
    },
    async dispose() {
      for (const controller of active.keys())
        controller.abort(new Error('Agent disposed'));
      await Promise.allSettled(active.values());
      await operation.dispose();
    },
  };
}

function outputErrorSource(error: Error): {
  sourceKeys: string[];
  sourceDigest: string | null;
} {
  const candidate = error as Error & {
    sourceKeys?: unknown;
    sourceDigest?: unknown;
  };
  return {
    sourceKeys: Array.isArray(candidate.sourceKeys)
      ? candidate.sourceKeys.filter(
          (value): value is string => typeof value === 'string',
        )
      : [],
    sourceDigest:
      typeof candidate.sourceDigest === 'string'
        ? candidate.sourceDigest
        : null,
  };
}

function diagnosticSource(output: unknown): {
  sourceKeys: string[];
  sourceDigest: string | null;
} {
  if (output === null || typeof output !== 'object' || Array.isArray(output))
    return { sourceKeys: [], sourceDigest: null };
  try {
    return {
      sourceKeys: Object.keys(output).sort(),
      sourceDigest: digest(output),
    };
  } catch {
    return { sourceKeys: Object.keys(output).sort(), sourceDigest: null };
  }
}
