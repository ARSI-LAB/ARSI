/** A business rejection with no outstanding side effects. The owning caller may
 * handle it; an unhandled top-level rejection still fails the experiment.
 * Never use this for cancellation, infrastructure failure or uncertain cleanup.
 */
export class OperationRejectedError extends Error {
  override readonly name: string = 'OperationRejectedError';
}

/** A backend returned an invalid terminal response. */
export class AgentOutputError extends Error {
  override readonly name: string = 'AgentOutputError';
}

export function isConfirmedAgentOutputError(
  error: unknown,
): error is AgentOutputError {
  return (
    error instanceof AgentOutputError &&
    (!('status' in error) || error.status === 'failed')
  );
}

/** All permitted rounds settled without the business plugin's required delivery. */
export class AgentDeliveryIncompleteError extends OperationRejectedError {
  override readonly name = 'AgentDeliveryIncompleteError';
}

/** A backend confirmed before execution that the saved native session cannot be resumed. */
export class AgentSessionUnavailableError extends Error {
  override readonly name = 'AgentSessionUnavailableError';
}
