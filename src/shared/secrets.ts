// Copyright 2026 Huawei Technologies Co., Ltd.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import type { JsonObject, JsonValue } from '../contracts/json.js';

/** A private record must not be projected into either a short preview or detailed evidence. */
export function isPrivateRecord(value: JsonObject): boolean {
  return (
    value.access === 'private' ||
    value.visibility === 'private' ||
    value.private === true ||
    value.role === 'system' ||
    value.type === 'thinking' ||
    value.type === 'reasoning'
  );
}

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
