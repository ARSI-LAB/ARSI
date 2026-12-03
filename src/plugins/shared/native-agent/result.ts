import { AgentOutputError } from '../../../contracts/runtime/errors.js';
import type { JsonObject } from '../../../contracts/index.js';
import { canonical, object } from '../../../shared/json.js';

export function outputInstructions(schema: JsonObject): string {
  return (
    'Return only a JSON object conforming to this JSON Schema as your final response, without a result envelope or prose.\n\n' +
    canonical(schema)
  );
}

/** Decode the final model answer once; native protocol parsing stays in adapters. */
export function parseAgentResult(text: string): JsonObject {
  const trimmed = text.trim();
  const whole = parseJsonObject(trimmed);
  if (whole) return whole;

  const fenced = [
    ...trimmed.matchAll(/```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```/giu),
  ].flatMap((match) => {
    const value = parseJsonObject(match[1] ?? '');
    return value ? [value] : [];
  });
  if (fenced.length === 1) return fenced[0]!;
  if (fenced.length > 1)
    throw new AgentOutputError(
      'Agent final response contains multiple JSON objects',
    );

  const embedded = collectTopLevelJsonObjects(trimmed);
  if (embedded.length === 1) return embedded[0]!;
  if (embedded.length > 1)
    throw new AgentOutputError(
      'Agent final response contains multiple JSON objects',
    );

  throw new AgentOutputError('Agent final response must be a JSON object');
}

function parseJsonObject(text: string): JsonObject | null {
  try {
    return object(JSON.parse(text.trim()));
  } catch {
    return null;
  }
}

/**
 * Extract a single top-level object while ignoring braces inside JSON strings.
 * Prose around the object is tolerated; multiple complete objects remain
 * ambiguous and are rejected instead of guessed.
 */
function collectTopLevelJsonObjects(text: string): JsonObject[] {
  const values: JsonObject[] = [];
  let depth = 0;
  let start = -1;
  let quoted = false;
  let escaped = false;
  for (let index = 0; index < text.length; index++) {
    const character = text[index]!;
    if (depth > 0 && quoted) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') quoted = false;
      continue;
    }
    if (depth > 0 && character === '"') {
      quoted = true;
      continue;
    }
    if (character === '{') {
      if (depth === 0) start = index;
      depth++;
    } else if (character === '}' && depth > 0) {
      depth--;
      if (depth === 0 && start >= 0) {
        const value = parseJsonObject(text.slice(start, index + 1));
        if (value) values.push(value);
        start = -1;
      }
    }
  }
  return values;
}
