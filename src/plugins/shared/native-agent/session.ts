import type { AgentInput, RuntimeContext } from '../../../contracts/index.js';

/** Keep a native conversation when Runtime may need another delivery round. */
export function shouldRetainAgentSession(
  request: AgentInput,
  context: RuntimeContext,
): boolean {
  return Boolean(
    request.sessionId ||
      request.tools?.length ||
      context.agentDelivery?.missingDelivery ||
      (request.capture?.length && context.agentDelivery?.validateFile),
  );
}
