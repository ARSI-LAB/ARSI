import type { JsonObject } from '../json.js';

/** A business rejection with no outstanding side effects. The owning caller may
 * handle it; an unhandled top-level rejection still fails the experiment.
 * Never use this for cancellation, infrastructure failure or uncertain cleanup.
 */
export class OperationRejectedError extends Error {
  override readonly name: string = 'OperationRejectedError';
}

/** A model result failed the caller's requested output contract. */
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

export function isRetryableAgentOutputError(
  error: unknown,
): error is AgentOutputError {
  return (
    isConfirmedAgentOutputError(error) &&
    !(error instanceof AgentOutputRetriesExhaustedError)
  );
}

/** Carries the admitted contract for a caller deciding how to handle exhaustion. */
export class AgentOutputRetriesExhaustedError extends AgentOutputError {
  constructor(
    retries: number,
    cause: AgentOutputError,
    readonly outputSchema: JsonObject,
  ) {
    super(
      `Agent output remained invalid after ${retries} format retries. ${cause.message}`,
      { cause },
    );
  }
}
