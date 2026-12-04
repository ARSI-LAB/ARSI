import { basename, dirname } from 'node:path';
import type {
  AgentInput,
  AgentOutput,
  RuntimeContext,
} from '../../contracts/index.js';
import {
  AgentOutputError,
  AgentOutputRetriesExhaustedError,
  isRetryableAgentOutputError,
} from '../../contracts/runtime/errors.js';
import { freezeSnapshot, object } from '../../shared/json.js';
import { errorText } from '../../shared/errors.js';
import { agentExecutionDeadline } from '../../shared/agent-deadline.js';
import {
  formatCorrection,
  maxAgentFormatRetries,
  validatedFallback,
} from '../../shared/agent-output.js';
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
  return async function (agentRef, input, options, policyPath) {
    const timeoutMs = bindingTimeout(agentRef);
    using deadline =
      timeoutMs === undefined
        ? undefined
        : agentExecutionDeadline(this.signal, timeoutMs);
    const signal = deadline?.signal ?? this.signal;
    const request = structuredClone(input);
    const fallbackOutput = structuredClone(
      options?.fallbackOutput ?? request.outputSchema.default,
    );
    let requestPath = policyPath;
    const recovery = options?.retryInvalidOutput !== false;
    const explicit = options?.retryInvalidOutput === true;
    if (recovery && !requestPath) {
      // A resumed parent prepares the same project under a different absolute cwd.
      const key = agentReplayKey(
        agentRef,
        this.callId,
        this.callId,
        request,
        `artifact:${basename(dirname(request.cwd))}`,
      );
      requestPath = `${key}/default`;
      if (explicit) {
        const occurrence = (occurrences.get(key) ?? 0) + 1;
        occurrences.set(key, occurrence);
        requestPath = `${key}/${occurrence}`;
      }
    }
    let message = request.message;
    let phase: 'first' | 'default' | 'retry' = explicit ? 'first' : 'default';
    for (let retry = 0; ; retry++) {
      signal.throwIfAborted();
      const event = freezeSnapshot({
        experimentId: this.experimentId,
        callerBindingId: this.bindingId,
        callerDirectory: this.directory,
        agentRef,
        input: { ...request, message },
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
      const final = retry === maxAgentFormatRetries;
      try {
        const output = object(
          await calls.invoke(
            agentRef,
            admitted,
            this,
            !explicit && retry === 0
              ? policyPath
              : requestPath && `${requestPath}/attempt-${retry}`,
            {
              metadata: decision.metadata,
              deadlineSignal: deadline?.signal,
              outputRecovery: recovery ? phase : undefined,
            },
          ),
        );
        deadline?.signal.throwIfAborted();
        return output;
      } catch (error) {
        if (!recovery || !isRetryableAgentOutputError(error)) throw error;
        signal.throwIfAborted();
        this.scope?.signal.throwIfAborted();
        if (final) {
          const fallback = validatedFallback(
            fallbackOutput,
            request.outputSchema,
            admitted.outputSchema,
          );
          if (
            fallback &&
            typeof fallback === 'object' &&
            !Array.isArray(fallback)
          )
            return fallback;
          throw new AgentOutputRetriesExhaustedError(
            retry,
            new AgentOutputError(errorText(error.message), { cause: error }),
            admitted.outputSchema,
          );
        }
        message = formatCorrection(request.message, retry + 1, error);
        phase = 'retry';
      }
    }
  };
}
