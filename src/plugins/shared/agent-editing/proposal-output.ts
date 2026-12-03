import type {
  AgentInput,
  JsonObject,
  RuntimeContext,
} from '../../../contracts/index.js';
import { AgentOutputRetriesExhaustedError } from '../../../contracts/runtime/errors.js';
import { SchemaValidationError, validate } from '../../../shared/schema.js';

export async function requestProposalOutput(
  context: RuntimeContext,
  agentRef: string,
  request: AgentInput & { outputSchema: JsonObject },
): Promise<JsonObject> {
  try {
    return await context.invokeAgent(agentRef, request, {
      retryInvalidOutput: true,
    });
  } catch (error) {
    if (!(error instanceof AgentOutputRetriesExhaustedError)) throw error;
    context.signal.throwIfAborted();
    context.scope?.signal.throwIfAborted();
    const original = request.outputSchema;
    if (
      !Array.isArray(original.required) ||
      !original.required.includes('proposals')
    )
      throw error;
    const batch: JsonObject = { proposals: [] };
    try {
      validate(original, batch);
      validate(error.outputSchema, batch);
      // Admission may have added defaults. Check the returned value against the caller's contract too.
      validate(original, structuredClone(batch));
    } catch (invalidBatch) {
      if (!(invalidBatch instanceof SchemaValidationError)) throw invalidBatch;
      throw error;
    }
    return batch;
  }
}
