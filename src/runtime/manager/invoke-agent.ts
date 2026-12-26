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

import { basename, dirname } from 'node:path';
import type {
  AgentInput,
  AgentOutput,
  BeforeAgentInvokeEvent,
  JsonObject,
  RuntimeContext,
} from '../../contracts/index.js';
import { freezeSnapshot } from '../../shared/json.js';
import { isUnknownOutcome } from '../../shared/errors.js';
import { agentContract } from '../../contracts/plugin-types/agent.js';
import { parseConfig } from '../../shared/schema.js';
import { agentExecutionDeadline } from '../../shared/agent-deadline.js';
import { agentSupplementLimit } from '../../shared/agent-delivery.js';
import {
  activeTools,
  assertAgentAdmission,
} from '../services/agent-execution/runtime-tools.js';
import { assertCallAdmitted, type CallExecutor } from './calls.js';
import { agentReplayKey } from './retry.js';
import {
  composeEvidenceReader,
  evidenceReader,
} from '../services/agent-execution/evidence-tool.js';
import { withEventSignal } from '../services/events.js';

export interface AgentPreparation {
  attach(
    event: BeforeAgentInvokeEvent,
    caller: RuntimeContext,
    input: AgentInput,
    path: string,
    signal: AbortSignal,
    deadline: number,
  ): Promise<
    | { input: AgentInput; context: RuntimeContext; metadata: JsonObject }
    | undefined
  >;
}

export function createAgentInvoker(
  calls: CallExecutor,
  delivery: AgentPreparation | undefined,
  bindingTimeout: (agentRef: string) => number | undefined,
  experimentDeadline?: number,
): (
  this: RuntimeContext,
  agentRef: string,
  input: AgentInput,
  options?: Parameters<RuntimeContext['invokeAgent']>[2],
  policyPath?: string,
) => Promise<AgentOutput> {
  const occurrences = new Map<string, number>();
  const unconfirmed = new Map<string, unknown>();
  return async function (agentRef, input, options, policyPath) {
    agentSupplementLimit(options?.maxSupplements);
    const timeoutMs = bindingTimeout(agentRef);
    const deadlineAt = Math.min(
      experimentDeadline ?? Infinity,
      this.scope?.deadlineAt ?? Infinity,
      timeoutMs === undefined ? Infinity : Date.now() + timeoutMs,
    );
    using deadline =
      timeoutMs === undefined
        ? undefined
        : agentExecutionDeadline(this.signal, timeoutMs);
    const signal = deadline?.signal ?? this.signal;
    const request = structuredClone(input);
    signal.throwIfAborted();
    // Preserve caller order even when concurrent admission hooks settle in reverse.
    const reader = evidenceReader(this, agentRef, request);
    const key =
      policyPath ??
      agentReplayKey(
        agentRef,
        this.callId,
        request,
        'artifact:' + basename(dirname(request.cwd)),
        reader?.key ?? activeTools(this)?.replayKey,
      );
    const owner = policyPath ?? this.callId;
    if (unconfirmed.has(owner)) throw unconfirmed.get(owner);
    let path = policyPath;
    if (!path) {
      const occurrence = (occurrences.get(key) ?? 0) + 1;
      occurrences.set(key, occurrence);
      path = key + '/' + occurrence;
    }
    const event = freezeSnapshot({
      experimentId: this.experimentId,
      callerBindingId: this.bindingId,
      callerDirectory: this.directory,
      agentRef,
      input: request,
    });
    const decision = await this.event.waterfall(
      'rsi/before-agent-invoke',
      withEventSignal(event, signal),
      async () => ({ kind: 'proceed', input: structuredClone(event.input) }),
    );
    signal.throwIfAborted();
    assertCallAdmitted(decision);
    const admitted = structuredClone(decision.input);
    assertAgentAdmission(request, admitted);
    if (unconfirmed.has(owner)) throw unconfirmed.get(owner);
    const attached = await delivery?.attach(
      event,
      this,
      admitted,
      path,
      signal,
      deadlineAt,
    );
    signal.throwIfAborted();
    const prepared = composeEvidenceReader(
      attached?.context ?? this,
      attached?.input ?? admitted,
      reader,
    );
    const output = await calls
      .invoke(
        agentRef,
        prepared.input,
        prepared.context.extend({ agentDelivery: options }),
        path,
        {
          metadata: attached
            ? { ...decision.metadata, ...attached.metadata }
            : decision.metadata,
          deadlineSignal: deadline?.signal,
        },
      )
      .catch((error: unknown) => {
        if (isUnknownOutcome(error)) unconfirmed.set(owner, error);
        throw error;
      });
    deadline?.signal.throwIfAborted();
    return parseConfig<AgentOutput>(
      agentContract.output_schema,
      output,
      'Agent delivery',
    );
  };
}
