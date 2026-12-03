import { rm } from 'node:fs/promises';
import type {
  AgentObservation,
  EventPipeline,
  JsonObject,
  Operation,
} from '../../../contracts/index.js';
import { AgentOutputError } from '../../../contracts/runtime/errors.js';
import {
  agentContract,
  type AgentInput,
} from '../../../contracts/plugin-types/agent.js';
import { agentObservationSchema } from '../../../contracts/models/agent-record.js';
import {
  compileSchema,
  parseConfig,
  validateSchemaDefinition,
} from '../../../shared/schema.js';
import { object } from '../../../shared/json.js';
import { FileAgentRecorder } from '../../storage/agent-records.js';
import { agentProgress } from './progress.js';
import {
  prepareEditAttempt,
  saveEditSnapshot,
  savedEditSnapshot,
} from './edit-snapshot.js';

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
      if (request.outputSchema)
        validateSchemaDefinition(request.outputSchema, 'Agent outputSchema');
      if (request.capture && (request.outputSchema || request.role))
        throw new Error(
          'File capture requires a main Agent task without outputSchema',
        );
      context.signal.throwIfAborted();
      if (request.capture) {
        const saved = await savedEditSnapshot(context);
        if (saved) return saved;
      }
      const validateOutput =
        request.outputSchema === undefined
          ? undefined
          : compileSchema(request.outputSchema, 'Agent output');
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
        let attempt: string | undefined;
        try {
          if (request.capture)
            attempt = await prepareEditAttempt(
              request.cwd,
              request.capture,
              context,
            );
          const cwd = attempt ?? request.cwd;
          const scope = context.extend({
            agentProject: cwd,
            signal,
            event: { ...context.event, emit },
          });
          signal.throwIfAborted();
          const output = await operation.execute(
            attempt ? { ...object(input), cwd } : input,
            scope,
          );
          signal.throwIfAborted();
          let result: JsonObject;
          try {
            validateOutput?.(output);
            result = object(output);
            if (!validateOutput && typeof result.text !== 'string')
              throw new Error('Agent reply text must be a string');
          } catch (error) {
            throw new AgentOutputError(
              error instanceof Error ? error.message : String(error),
              { cause: error },
            );
          }
          if (request.capture && attempt) {
            if (typeof result.text !== 'string')
              throw new Error('Invalid Agent reply text');
            return await saveEditSnapshot(
              scope,
              attempt,
              request.capture,
              result.text,
              request.cwd,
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
          if (attempt) await rm(attempt, { recursive: true, force: true });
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
