import { basename, dirname } from 'node:path';
import type { RuntimeContext } from '../../contracts/index.js';
import {
  AgentOutputRetriesExhaustedError,
  isRetryableAgentOutputError,
} from '../../contracts/runtime/errors.js';
import { freezeSnapshot, object } from '../../shared/json.js';
import { errorText } from '../../shared/errors.js';
import type { MemoryDelivery } from '../evolution/memory-delivery.js';
import { assertCallAdmitted, type CallExecutor } from './calls.js';
import { agentReplayKey } from './retry.js';

const maxFormatRetries = 3;

export function createAgentInvoker(
  calls: CallExecutor,
  delivery: MemoryDelivery | undefined,
  assertAgentBinding: (agentRef: string) => void,
): RuntimeContext['invokeAgent'] {
  const occurrences = new Map<string, number>();
  return async function (agentRef, input, options) {
    assertAgentBinding(agentRef);
    const request = structuredClone(input);
    let requestPath: string | undefined;
    if (
      request.outputSchema !== undefined &&
      options?.retryInvalidOutput === true
    ) {
      // A resumed parent prepares the same project under a different absolute cwd.
      const identity = agentReplayKey(
        agentRef,
        this.callId,
        this.callId,
        request,
        `artifact:${basename(dirname(request.cwd))}`,
      );
      const occurrence = (occurrences.get(identity) ?? 0) + 1;
      occurrences.set(identity, occurrence);
      requestPath = `${identity}/${occurrence}`;
    }
    let message = request.message;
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
      const schema = admitted.outputSchema;
      const recoverOutput = requestPath !== undefined && schema !== undefined;
      const final = retry === maxFormatRetries;
      try {
        return object(
          await calls.invoke(
            agentRef,
            admitted,
            this,
            recoverOutput ? `${requestPath}/attempt-${retry}` : undefined,
            {
              metadata: decision.metadata,
              outputRecovery: recoverOutput
                ? retry === 0
                  ? 'first'
                  : final
                    ? 'final'
                    : 'retry'
                : undefined,
            },
          ),
        );
      } catch (error) {
        if (!recoverOutput || !isRetryableAgentOutputError(error)) throw error;
        this.signal.throwIfAborted();
        this.scope?.signal.throwIfAborted();
        if (final)
          throw new AgentOutputRetriesExhaustedError(retry, error, schema);
        message = `${request.message}\n\nFormat retry ${retry + 1} of ${maxFormatRetries}. The previous response failed validation: ${errorText(error.message)}\nReturn the complete response as JSON matching the requested schema.`;
      }
    }
  };
}
