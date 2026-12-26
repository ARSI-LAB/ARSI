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
import { deliverySupplement } from '../../../shared/agent-delivery.js';
import { activeTools, type DeliveryMetrics } from './runtime-tools.js';
import { agentProgress } from './progress.js';
import { deliverAgentTask, type AdmittedAgentInput } from './delivery.js';

function observedRounds(
  operation: Operation,
  record: (observation: AgentObservation, round: number) => void,
): Operation['execute'] {
  let launches = 0;
  return async (input, context) => {
    const round = ++launches;
    const tools = activeTools(context);
    const metrics = tools?.deliveryMetrics;
    tools?.beginTurn?.();
    const started = performance.now();
    const launch: DeliveryMetrics['rounds'][number] | undefined = metrics && {
      callId: context.callId,
      round,
      supplement:
        deliverySupplement in context && context[deliverySupplement] === true,
      resumedSession: Boolean(
        input && typeof input === 'object' && 'sessionId' in input,
      ),
      returnedSession: false,
      usageReports: 0,
    };
    if (launch) metrics?.rounds.push(launch);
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
        if (launch && observation.event.type === 'usage.reported')
          launch.usageReports++;
        // Pi emits an assistant message before its tool calls. The app server
        // can report session usage without text on a tool-only response.
        const { event } = observation;
        if (
          observation.runId === 'main' &&
          ((event.type === 'message.completed' && event.role === 'assistant') ||
            (event.type === 'usage.reported' && event.scope === 'session'))
        )
          tools?.beginTurn?.();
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
      const reply = await operation.execute(
        input,
        context.extend({ event: { ...context.event, emit } }),
      );
      if (launch)
        launch.returnedSession = Boolean(
          reply &&
            typeof reply === 'object' &&
            'sessionId' in reply &&
            reply.sessionId,
        );
      return reply;
    } finally {
      if (launch) launch.durationMs = performance.now() - started;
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
