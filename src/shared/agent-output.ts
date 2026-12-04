import { isDeepStrictEqual } from 'node:util';
import type { AgentOutputError } from '../contracts/runtime/errors.js';
import type { JsonSchema, JsonValue } from '../contracts/json.js';
import { errorText } from './errors.js';
import { SchemaValidationError, validate } from './schema.js';

export const maxAgentFormatRetries = 3;

/** Defaults may be inserted by either schema. The final value must satisfy both. */
export function validatedFallback<T extends JsonValue>(
  value: T | undefined,
  requested: JsonSchema,
  admitted: JsonSchema = requested,
): T | undefined {
  if (value === undefined) return undefined;
  if (requested === admitted) return normalizeFallback(value, [requested]);
  const fallback = normalizeFallback(value, [requested, admitted]);
  // If defaults compete for the same field, the admitted default may satisfy both.
  return fallback !== undefined
    ? fallback
    : normalizeFallback(value, [admitted, requested]);
}

function normalizeFallback<T extends JsonValue>(
  value: T,
  schemas: JsonSchema[],
): T | undefined {
  const fallback = structuredClone(value);
  // Conditional defaults can enable defaults in the other schema. Bound the
  // number of passes in case recursive schemas keep extending the value.
  for (let pass = 0; pass < 16; pass++) {
    const before = structuredClone(fallback);
    let valid = true;
    for (const schema of schemas) {
      try {
        validate(schema, fallback);
      } catch (error) {
        if (!(error instanceof SchemaValidationError)) throw error;
        valid = false;
      }
    }
    if (isDeepStrictEqual(fallback, before))
      return valid ? fallback : undefined;
  }
  return undefined;
}

export function formatCorrection(
  task: string,
  retry: number,
  error: AgentOutputError,
): string {
  // The admitted message is part of the persisted attempt identity.
  return `${task}\n\nFormat retry ${retry} of ${maxAgentFormatRetries}. The previous response failed validation: ${errorText(error.message)}\nReturn the complete response as JSON matching the requested schema.`;
}

/** Confirmed parser/schema diagnostics emitted before errors carried a stable name. */
export function isLegacyAgentOutputMessage(message: string): boolean {
  return (
    message === 'Agent final response must be a JSON object' ||
    message === 'Claude Code returned no structured output' ||
    message === 'Claude Code structured output must be a JSON object' ||
    /^Agent output: data(?:[ /]|$)/u.test(message)
  );
}
