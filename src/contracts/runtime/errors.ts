/** A business rejection with no outstanding side effects. The owning caller may
 * handle it; an unhandled top-level rejection still fails the experiment.
 * Never use this for cancellation, infrastructure failure or uncertain cleanup.
 */
export class OperationRejectedError extends Error {
  override readonly name: string = 'OperationRejectedError';
}

/** A model result failed the caller's requested output contract. */
export class AgentOutputError extends OperationRejectedError {
  override readonly name = 'AgentOutputError';
  readonly sourceKeys: string[];
  readonly sourceDigest: string | null;

  constructor(
    message: string,
    options: ErrorOptions & {
      sourceKeys?: string[];
      sourceDigest?: string | null;
    } = {},
  ) {
    super(message, options);
    this.sourceKeys = [...(options.sourceKeys ?? [])];
    this.sourceDigest = options.sourceDigest ?? null;
  }
}

/**
 * Recognize Agent output failures even if an adapter or worker recreates the
 * error and loses the local class identity.
 */
export function isAgentOutputError(
  error: unknown,
  seen = new Set<unknown>(),
): error is Error {
  if (error instanceof AgentOutputError) return true;
  if (error === null || typeof error !== 'object' || seen.has(error))
    return false;
  seen.add(error);

  const candidate = error as {
    name?: unknown;
    message?: unknown;
    cause?: unknown;
  };
  if (candidate.name === 'AgentOutputError') return true;
  if (
    typeof candidate.message === 'string' &&
    /^(?:Agent output:|Agent final response must be a JSON object)/u.test(
      candidate.message,
    )
  )
    return true;
  return 'cause' in candidate
    ? isAgentOutputError(candidate.cause, seen)
    : false;
}
