import type {
  AgentInput,
  JsonObject,
  RuntimeContext,
} from '../../../contracts/index.js';
import { AgentOutputError } from '../../../contracts/runtime/errors.js';
import { SchemaValidationError, validate } from '../../../shared/schema.js';

const maxFormatRetries = 3;

function emptyProposalBatch(schema: JsonObject): JsonObject | undefined {
  if (!Array.isArray(schema.required) || !schema.required.includes('proposals'))
    return;
  const batch: JsonObject = { proposals: [] };
  try {
    validate(schema, batch);
    return batch;
  } catch (error) {
    if (!(error instanceof SchemaValidationError)) throw error;
    return;
  }
}

export async function requestProposalOutput(
  context: RuntimeContext,
  agentRef: string,
  request: AgentInput,
): Promise<JsonObject> {
  let message = request.message;
  for (let retry = 0; ; retry++) {
    try {
      return await context.invokeAgent(agentRef, { ...request, message });
    } catch (error) {
      if (!(error instanceof AgentOutputError)) throw error;
      context.signal.throwIfAborted();
      context.scope?.signal.throwIfAborted();
      if (retry === maxFormatRetries) {
        const batch = emptyProposalBatch(request.outputSchema);
        if (batch) return batch;
        throw new AgentOutputError(
          `No valid proposal after ${retry} format retries. ${error.message}`,
          { cause: error },
        );
      }
      message = `${request.message}\n\nFormat retry ${retry + 1} of ${maxFormatRetries}. The previous response failed validation: ${error.message}\nReturn the complete proposal as JSON matching the requested schema.`;
    }
  }
}
