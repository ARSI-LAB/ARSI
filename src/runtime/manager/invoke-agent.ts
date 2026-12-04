import { basename, dirname } from 'node:path';
import type {
  AgentInput,
  AgentOutput,
  RuntimeContext,
} from '../../contracts/index.js';
import { freezeSnapshot, digest } from '../../shared/json.js';
import { agentContract } from '../../contracts/plugin-types/agent.js';
import { parseConfig } from '../../shared/schema.js';
import { agentExecutionDeadline } from '../../shared/agent-deadline.js';
import type { MemoryDelivery } from '../evolution/memory-delivery.js';
import { assertCallAdmitted, type CallExecutor } from './calls.js';
import { agentReplayKey } from './retry.js';
import { withEventSignal } from '../services/events.js';

export function createAgentInvoker(
  calls: CallExecutor,
  delivery: MemoryDelivery | undefined,
  bindingTimeout: (agentRef: string) => number | undefined,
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
    const timeoutMs = bindingTimeout(agentRef);
    using deadline =
      timeoutMs === undefined
        ? undefined
        : agentExecutionDeadline(this.signal, timeoutMs);
    const signal = deadline?.signal ?? this.signal;
    const request = structuredClone(input);
    signal.throwIfAborted();
    // Preserve caller order even when concurrent admission hooks settle in reverse.
    const key =
      policyPath ??
      agentReplayKey(
        agentRef,
        this.callId,
        request,
        'artifact:' + basename(dirname(request.cwd)),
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
    delivery?.pin(event, this);
    const decision = await this.event.waterfall(
      'rsi/before-agent-invoke',
      withEventSignal(event, signal),
      async () => ({ kind: 'proceed', input: structuredClone(event.input) }),
    );
    signal.throwIfAborted();
    assertCallAdmitted(decision);
    const admitted = structuredClone(decision.input);
    if (
      digest(admitted.tools ?? []) !== digest(request.tools ?? []) ||
      digest(admitted.capture ?? []) !== digest(request.capture ?? [])
    )
      throw new Error(
        'Agent admission cannot change the business tools or capture directories',
      );
    if (unconfirmed.has(owner)) throw unconfirmed.get(owner);
    const output = await calls
      .invoke(
        agentRef,
        admitted,
        this.extend({ agentDelivery: options }),
        path,
        {
          metadata: decision.metadata,
          deadlineSignal: deadline?.signal,
        },
      )
      .catch((error: unknown) => {
        if (
          error &&
          typeof error === 'object' &&
          'status' in error &&
          error.status === 'unknown'
        )
          unconfirmed.set(owner, error);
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
