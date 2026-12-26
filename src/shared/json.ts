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

import { createHash } from 'node:crypto';
import type { JsonObject, JsonValue } from '../contracts/index.js';
/** Freeze an owned JSON snapshot iteratively, rejecting cycles; callers copy before handing over ownership. */
export function freezeSnapshot<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  const active = new WeakSet<object>();
  const completed = new WeakSet<object>();
  const stack: { node: object; exit: boolean }[] = [
    { node: value, exit: false },
  ];
  while (stack.length) {
    const { node, exit } = stack.pop()!;
    if (exit) {
      Object.freeze(node);
      active.delete(node);
      completed.add(node);
      continue;
    }
    if (active.has(node)) throw new Error('Cannot freeze cyclic snapshot');
    if (completed.has(node)) continue;
    active.add(node);
    stack.push({ node, exit: true });
    const children: unknown[] = Object.values(node);
    for (const child of children.reverse())
      if (child !== null && typeof child === 'object')
        stack.push({ node: child, exit: false });
  }
  return value;
}
export function object(value: unknown, label = 'value'): JsonObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`${label}: expected object`);
  json(value);
  return value as JsonObject;
}
export function json(value: unknown): asserts value is JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (Array.isArray(value)) {
    for (const item of value) json(item);
    return;
  }
  if (
    value &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    for (const [key, entry] of Object.entries(value)) {
      if (['__proto__', 'constructor', 'prototype'].includes(key))
        throw new Error(`Forbidden key ${key}`);
      json(entry);
    }
    return;
  }
  throw new Error('Expected finite JSON data');
}
export function string(value: unknown, label = 'value'): string {
  if (typeof value !== 'string' || !value.length)
    throw new Error(`${label}: expected non-empty string`);
  return value;
}
export function strings(value: unknown, label = 'value'): string[] {
  if (!Array.isArray(value)) throw new Error(`${label}: expected array`);
  return value.map((v) => string(v, label));
}
// Bound each emitted string even when one file contains many escaped characters.
// Keep surrogate pairs together so JSON.stringify uses the same escaping as one pass.
const chunkSize = 64 * 1024;
function* encode(value: JsonValue): Generator<string> {
  if (typeof value === 'string' && value.length > chunkSize) {
    yield '"';
    let offset = 0;
    while (offset < value.length) {
      let end = Math.min(offset + chunkSize, value.length);
      const last = value.charCodeAt(end - 1);
      if (end < value.length && last >= 0xd800 && last <= 0xdbff) end--;
      yield JSON.stringify(value.slice(offset, end)).slice(1, -1);
      offset = end;
    }
    yield '"';
  } else if (Array.isArray(value)) {
    yield '[';
    for (const [i, item] of value.entries()) {
      if (i) yield ',';
      yield* encode(item);
    }
    yield ']';
  } else if (value !== null && typeof value === 'object') {
    yield '{';
    for (const [i, key] of Object.keys(value).sort().entries()) {
      if (i) yield ',';
      yield* encode(key);
      yield ':';
      yield* encode(value[key]);
    }
    yield '}';
  } else {
    yield JSON.stringify(value);
  }
}

/** Same canonical bytes for in-memory documents, immutable storage and digests. */
export function* canonicalChunks(value: unknown): Generator<string> {
  json(value);
  let pending = '';
  for (const token of encode(value)) {
    pending += token;
    if (pending.length >= chunkSize) {
      yield pending;
      pending = '';
    }
  }
  if (pending) yield pending;
}
export function canonical(value: unknown): string {
  return Array.from(canonicalChunks(value)).join('');
}
export function digest(value: unknown): string {
  const hash = createHash('sha256');
  for (const chunk of canonicalChunks(value)) hash.update(chunk);
  return hash.digest('hex');
}
export function sameJson(left: JsonValue, right: JsonValue): boolean {
  const other = canonicalChunks(right);
  for (const chunk of canonicalChunks(left))
    if (other.next().value !== chunk) return false;
  return other.next().done === true;
}
export function unknownKeys(
  value: JsonObject,
  allowed: string[],
  label: string,
): void {
  for (const key of Object.keys(value))
    if (!allowed.includes(key))
      throw new Error(`${label}: unknown field ${key}`);
}
