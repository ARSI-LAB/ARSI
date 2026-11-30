import { AgentOutputError } from '../../../contracts/runtime/errors.js';
import type { JsonObject } from '../../../contracts/index.js';
import { canonical, digest, object } from '../../../shared/json.js';

export function outputInstructions(schema: JsonObject): string {
  return (
    'Return only a JSON object conforming to this JSON Schema as your final response, without a result envelope or prose.\n\n' +
    canonical(schema)
  );
}

/** Decode the final model answer once; native protocol parsing stays in adapters. */
export function parseAgentResult(text: string): JsonObject {
  const trimmed = text.trim();
  const extracted = selectFinalJsonRoot(trimmed);
  try {
    if (!extracted || !extracted.complete)
      throw new Error('The final response has no complete JSON root');
    return object(JSON.parse(extracted.value));
  } catch (error) {
    throw new AgentOutputError('Agent final response must be a JSON object', {
      cause: error,
      sourceKeys: [],
      sourceDigest: digest(text),
    });
  }
}

/**
 * Select the last top-level JSON root and preserve its validity. Earlier draft
 * or example objects cannot replace a later truncated final answer, and nested
 * values are never promoted to the response root.
 */
function selectFinalJsonRoot(text: string): {
  value: string;
  complete: boolean;
} | null {
  const roots: Array<{
    value: string;
    complete: boolean;
  }> = [];
  let quoted = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quoted) {
      if (character === '\\') escaped = true;
      else if (character === '"') quoted = false;
      continue;
    }
    if (character === '"') {
      quoted = true;
      continue;
    }
    if (character !== '{' && character !== '[') continue;
    const scanned = scanContainerAt(text, index);
    if (!scanned) continue;
    roots.push(scanned);
    if (!scanned.complete) break;
    index += scanned.value.length - 1;
  }
  return roots.at(-1) ?? null;
}

function scanContainerAt(
  text: string,
  start: number,
): { value: string; complete: boolean } | null {
  const stack: string[] = [];
  let quoted = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quoted) {
      if (character === '\\') escaped = true;
      else if (character === '"') quoted = false;
      continue;
    }
    if (character === '"') quoted = true;
    else if (character === '{' || character === '[') stack.push(character);
    else if (
      (character === '}' && stack.pop() !== '{') ||
      (character === ']' && stack.pop() !== '[')
    )
      return null;
    if (stack.length === 0 && !quoted) {
      return { value: text.slice(start, index + 1), complete: true };
    }
  }
  if (stack.length === 0 && !quoted) return null;
  return { value: text.slice(start), complete: false };
}
