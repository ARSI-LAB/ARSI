import type {
  AgentObservation,
  EventPipeline,
  JsonObject,
  Operation,
} from '../../../contracts/index.js';
import { agentContract } from '../../../contracts/plugin-types/agent.js';
import { agentObservationSchema } from '../../../contracts/models/agent-record.js';
import { parseConfig } from '../../../shared/schema.js';
import { FileAgentRecorder } from '../../storage/agent-records.js';
import { agentProgress } from './progress.js';
import { deliverAgentTask, type AdmittedAgentInput } from './delivery.js';

function observedRounds(
  operation: Operation,
  record: (observation: AgentObservation, round: number) => void,
): Operation['execute'] {
  let launches = 0;
  return async (input, context) => {
    const round = ++launches;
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
          record(
            {
              runId: 'main',
              event: {
                type: 'observation.gap',
                reason: error instanceof Error ? error.message : String(error),
              },
            },
            round,
          );
          return;
        }
        record(observation, round);
        if (!context.signal.aborted) {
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
    try {
      return await operation.execute(
        input,
        context.extend({ event: { ...context.event, emit } }),
      );
    } finally {
      reportProgress = undefined;
    }
  };
}

/** Installed by the registry for every Agent. Plugins need only execute/dispose. */
export function managedAgentOperation(operation: Operation): Operation {
  const active = new Map<AbortController, Promise<JsonObject>>();
  return {
    async execute(input, context) {
      const request = parseConfig<AdmittedAgentInput>(
        agentContract.input_schema,
        input,
        'Agent input',
      );
      context.signal.throwIfAborted();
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
        const record = (observation: AgentObservation, round: number): void => {
          if (recordingFailed || !recorder) return;
          try {
            recorder.record(observation, round);
          } catch {
            // Optional observation must never cancel or change the Agent result.
            recordingFailed = true;
          }
        };
        try {
          return await deliverAgentTask(
            { execute: observedRounds(operation, record) },
            request,
            context.extend({ signal }),
          );
        } finally {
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
