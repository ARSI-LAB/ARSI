import type { AgentInput, RuntimeContext } from '../../../contracts/index.js';
import { agentToolProject } from '../../../shared/agent-delivery.js';

/** A native workspace override would detach the Agent from the supplied files. */
export function checkProjectOverride(
  backend: string,
  request: AgentInput,
  context: RuntimeContext,
): void {
  if (request.capture)
    throw new Error(
      `${backend} workspace editing requires a fresh local session in the supplied directory`,
    );
  if (agentToolProject in context && context[agentToolProject])
    throw new Error(
      `${backend} project-relative tool files require a fresh local session in the supplied directory. Remove session and workspace overrides from config.options.`,
    );
}

/** Keep a native conversation when Runtime may need another delivery round. */
export function shouldRetainAgentSession(
  request: AgentInput,
  context: RuntimeContext,
): boolean {
  return Boolean(
    request.sessionId ||
      (context.agentDelivery?.maxSupplements !== 0 &&
        (context.agentDelivery?.missingDelivery ||
          (request.capture?.length && context.agentDelivery?.validateFile))),
  );
}
