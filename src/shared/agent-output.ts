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
  const fallback = structuredClone(value);
  try {
    validate(requested, fallback);
    if (admitted !== requested) {
      validate(admitted, fallback);
      validate(requested, fallback);
    }
    // Ajv only inserts missing defaults. Both schemas must accept the returned
    // value without inserting anything else during verification.
    const checked = structuredClone(fallback);
    validate(requested, checked);
    if (admitted !== requested) validate(admitted, checked);
    return isDeepStrictEqual(checked, fallback) ? fallback : undefined;
  } catch (error) {
    if (!(error instanceof SchemaValidationError)) throw error;
    return undefined;
  }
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
