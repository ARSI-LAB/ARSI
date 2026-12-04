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
import {
  formatCorrection,
  maxAgentFormatRetries,
  validatedFallback,
} from '../../shared/agent-output.js';
import type { MemoryDelivery } from '../evolution/memory-delivery.js';
import { assertCallAdmitted, type CallExecutor } from './calls.js';
import { agentReplayKey } from './retry.js';

export function createAgentInvoker(
  calls: CallExecutor,
  delivery: MemoryDelivery | undefined,
  assertAgentBinding: (agentRef: string) => void,
): (
  this: RuntimeContext,
  agentRef: string,
  input: AgentInput,
  options?: Parameters<RuntimeContext['invokeAgent']>[2],
  policyPath?: string,
) => Promise<AgentOutput> {
  const occurrences = new Map<string, number>();
  return async function (agentRef, input, options, policyPath) {
    assertAgentBinding(agentRef);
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
        event,
        async () => ({ kind: 'proceed', input: structuredClone(event.input) }),
      );
      this.signal.throwIfAborted();
      assertCallAdmitted(decision);
      const admitted = structuredClone(decision.input);
      const final = retry === maxAgentFormatRetries;
      try {
        return object(
          await calls.invoke(
            agentRef,
            admitted,
            this,
            !explicit && retry === 0
              ? policyPath
              : requestPath && `${requestPath}/attempt-${retry}`,
            {
              metadata: decision.metadata,
              outputRecovery: recovery ? phase : undefined,
            },
          ),
        );
      } catch (error) {
        if (!recovery || !isRetryableAgentOutputError(error)) throw error;
        this.signal.throwIfAborted();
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
