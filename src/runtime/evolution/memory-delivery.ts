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
  AgentInput,
  BeforeAgentInvokeEvent,
  BeforeAgentInvokeResult,
  JsonObject,
  JsonValue,
  RuntimeContext,
} from '../../contracts/index.js';
import { incidentCalls, sessionOf } from './session-history.js';
import { savedContext, evidenceDataset } from './global-reader.js';
import { parseLockedConfig } from './schema.js';
import { digest, string } from '../../shared/json.js';
import {
  activeTools,
  runtimeTools,
} from '../services/agent-execution/runtime-tools.js';
import { attemptKey } from '../storage/history.js';
import { callReference } from '../storage/session-memory.js';
import { MemoryTools, type Writer } from './memory-tools.js';
import { MemoryHistory } from './memory-history.js';
import { SessionReader, type ReadScope } from './session-reader.js';
import { GlobalReader } from './global-reader.js';
import type { MemoryConfig } from './schema.js';

export function attachMemory(
  input: AgentInput,
  caller: RuntimeContext,
  tools: MemoryTools,
): { input: AgentInput; context: RuntimeContext; metadata: JsonObject } {
  for (const item of input.tools ?? [])
    if (tools.handles(item.name))
      throw new Error('Reserved Memory tool name: ' + item.name);
  return {
    input: {
      ...input,
      tools: [...(input.tools ?? []), ...tools.tools],
      ...(tools.handles('write_session_note')
        ? {
            message:
              input.message +
              '\n\nYou may use write_session_note for new intent or an unverified hypothesis. Skip it if there is nothing to add.',
          }
        : {}),
    },
    metadata: {
      memory: {
        library: tools.global.lib.name,
        version: tools.global.version,
        sessionId: tools.reader.current,
      },
    },
    context: caller.extend({ [runtimeTools]: tools }),
  };
}

/** Admission controls tools only. Reading zero records leaves the task, native feedback and project untouched. */
export class MemoryDelivery {
  private readonly admitted = new WeakSet<BeforeAgentInvokeEvent>();
  constructor(
    private readonly config: MemoryConfig,
    private readonly dataset: JsonValue | undefined,
    private readonly root: () => RuntimeContext,
    private readonly policyScope: (path: string) => ReadScope,
  ) {}
  async prepare(
    event: BeforeAgentInvokeEvent,
    next: () => Promise<BeforeAgentInvokeResult>,
  ): Promise<BeforeAgentInvokeResult> {
    const decision = await next();
    if (
      decision.kind === 'proceed' &&
      (event.callerBindingId === '_reflection' ||
        this.config.consumers.includes(event.callerBindingId) ||
        (event.callerBindingId === '_root' &&
          this.config.consumers.includes(event.agentRef)))
    )
      this.admitted.add(event);
    return decision;
  }
  async attach(
    event: BeforeAgentInvokeEvent,
    caller: RuntimeContext,
    input: AgentInput,
    path: string,
    signal: AbortSignal,
  ) {
    if (!this.admitted.has(event) || caller.agentProject || activeTools(caller))
      return;
    const ctx = this.root().extend({ signal, scope: caller.scope });
    const history = new MemoryHistory(ctx, this.config, this.dataset);
    const reflection = event.callerBindingId === '_reflection';
    const direct = caller.callId === 'root';
    const record = direct
      ? undefined
      : await ctx.facts.read('calls', caller.callId);
    const scope = direct
      ? this.policyScope(path)
      : reflection
        ? { current: this.policyScope(path).current }
        : { caller: caller.callId };
    const reader = await SessionReader.open(history, scope);
    const global = await GlobalReader.open(ctx, this.config);
    const owner = record ? attemptKey(record) : path;
    const writer: Writer | undefined = reflection
      ? this.config.writers?.reflection
        ? { source: 'ReflectionMemory', owner }
        : undefined
      : this.config.writers?.bindings?.includes(
            direct ? event.agentRef : event.callerBindingId,
          )
        ? {
            source: 'AgentMemory',
            owner,
            ...(record ? { call: callReference(record) } : {}),
          }
        : undefined;
    return attachMemory(
      input,
      caller,
      new MemoryTools(reader, global, 'task', digest({ path, owner }), writer),
    );
  }
}

/** The supervisor owns the incident project. Memory reads stay in the original experiment. */
export async function watchdogMemory(
  scope: RuntimeContext,
  input: AgentInput,
  definition: JsonObject,
  incident: JsonObject,
): Promise<ReturnType<typeof attachMemory>> {
  const config = parseLockedConfig('memory', definition.memory!);
  const ctx = savedContext(scope, scope.experimentId);
  const history = new MemoryHistory(ctx, config, evidenceDataset(definition));
  const { index } = await history.index();
  const interrupted = incidentCalls(index, incident).at(-1);
  const reader = await SessionReader.open(history, {
    current: sessionOf(interrupted ?? {}),
    ...(interrupted
      ? { caller: string(interrupted.callId), includeInterrupted: true }
      : {}),
  });
  const global = await GlobalReader.open(ctx, config);
  const owner = string(incident.id);
  const writer: Writer | undefined = config.writers?.watchdog
    ? {
        source: 'WatchDogMemory',
        owner,
        ...(interrupted ? { call: callReference(interrupted) } : {}),
      }
    : undefined;
  return attachMemory(
    input,
    scope,
    new MemoryTools(reader, global, 'task', owner, writer),
  );
}
