import type { JsonValue } from '../contracts/json.js';

export const secretField =
  /api[-_]?key|token|secret|password|authorization|credential/i;

/** Include runtime inputs as well as declared configuration when masking diagnostics. */
export function collectSecrets(
  value: JsonValue | undefined,
  secrets: Set<string>,
): void {
  if (Array.isArray(value)) {
    for (const item of value) collectSecrets(item, secrets);
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (
        secretField.test(key) &&
        typeof child === 'string' &&
        child.length >= 4
      )
        secrets.add(child);
      collectSecrets(child, secrets);
    }
  }
}

export function payloadSecrets(
  value: JsonValue | undefined,
  known: readonly string[] = [],
): string[] {
  const secrets = new Set(known);
  collectSecrets(value, secrets);
  return [...secrets].sort((a, b) => b.length - a.length);
}

/** Environment credentials shared by evidence and read-only candidate projections. */
export function secretValues(): string[] {
  return Object.entries(process.env)
    .filter(
      ([key, value]) =>
        /key|token|secret|password|authorization/i.test(key) &&
        typeof value === 'string' &&
        value.length >= 8,
    )
    .map(([, value]) => value!);
}
export function redactText(text: string, secrets: readonly string[]): string {
  for (const secret of secrets) text = text.replaceAll(secret, '[REDACTED]');
  return text;
}

/** Remove known credentials from JSON string values while preserving its fields and structure. */
export function redactJsonSecrets(
  value: JsonValue,
  secrets: readonly string[],
): JsonValue {
  if (typeof value === 'string') return redactText(value, secrets);
  if (Array.isArray(value))
    return value.map((item) => redactJsonSecrets(item, secrets));
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        redactJsonSecrets(item, secrets),
      ]),
    );
  return value;
}
