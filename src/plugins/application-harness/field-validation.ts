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

import { isDeepStrictEqual } from 'node:util';
import { parse as toml } from 'smol-toml';
import { parseDocument } from 'yaml';
import type { JsonObject } from '../../contracts/index.js';
import { object, string, unknownKeys } from '../../shared/json.js';

function settings(input: unknown) {
  const doc = Array.isArray(input) ? input : object(input);
  function check(value: unknown): void {
    if (
      typeof value === 'number' &&
      Number.isInteger(value) &&
      !Number.isSafeInteger(value)
    )
      throw new Error('Unsafe integer in settings');
    if (value && typeof value === 'object') Object.values(value).forEach(check);
  }
  check(doc);
  return doc;
}

function decode(path: string, content: string) {
  if (path.endsWith('.toml')) return settings(structuredClone(toml(content)));
  const json = path.endsWith('.json');
  if (!json && !/\.ya?ml$/u.test(path))
    throw new Error('Unsupported field format');
  const document = parseDocument(content, {
    uniqueKeys: true,
    ...(json ? { schema: 'json' } : {}),
  });
  if (document.errors.length || document.warnings.length)
    throw new Error('Invalid or ambiguous settings');
  const value = settings(document.toJS({ maxAliasCount: 0 }));
  if (!json) {
    const legacy = parseDocument(content, {
      schema: 'yaml-1.1',
      uniqueKeys: true,
    });
    if (
      legacy.errors.length ||
      legacy.warnings.length ||
      !isDeepStrictEqual(value, legacy.toJS({ maxAliasCount: 0 }))
    )
      throw new Error('Ambiguous YAML settings');
  }
  if (json && !isDeepStrictEqual(value, JSON.parse(content)))
    throw new Error('Ambiguous JSON settings');
  return value;
}

// Compare parsed documents after removing only the explicitly authorized leaves.
// Field names use JSON pointers so a dot in a marketplace ID stays literal.
export function validateFields(
  path: string,
  fields: JsonObject,
  before: string,
  after?: string,
) {
  if (!Object.keys(fields).length) throw new Error('Choose at least one field');
  const initial = decode(path, before);
  const next = after === undefined ? undefined : decode(path, after);
  for (const [pointer, raw] of Object.entries(fields)) {
    if (!/^\/(?:[\w.@+-]+\/)*[\w.@+-]+$/u.test(pointer))
      throw new Error('Expected an absolute field pointer');
    const rule = object(raw, pointer);
    unknownKeys(rule, ['type', 'min', 'max', 'values'], pointer);
    const type = string(rule.type);
    const numeric = type === 'integer' || type === 'number';
    const list = type === 'array';
    const matches = (value: unknown) => {
      if (list)
        return (
          Array.isArray(value) &&
          value.every(
            (item) => typeof item === 'string' && item.trim().length > 0,
          ) &&
          new Set(value).size === value.length
        );
      if (type === 'integer') return Number.isSafeInteger(value);
      return (
        typeof value === type && (type !== 'number' || Number.isFinite(value))
      );
    };
    if (!numeric && !list && type !== 'boolean' && type !== 'string')
      throw new Error('Unsupported field type');
    const { min, max, values } = rule;
    if (
      (list && values === undefined) ||
      [min, max].some(
        (v) =>
          v !== undefined &&
          (!numeric ||
            !Number.isFinite(v) ||
            (type === 'integer' && !Number.isSafeInteger(v))),
      ) ||
      (typeof min === 'number' && typeof max === 'number' && min > max) ||
      (values !== undefined &&
        (!Array.isArray(values) || !values.length || !values.every(matches)))
    )
      throw new Error('Invalid field constraints ' + pointer);
    let original: unknown;
    for (const doc of [initial, next]) {
      if (!doc) continue;
      const parts = pointer.slice(1).split('/');
      const key = parts.pop()!;
      const container = (value: unknown, part: string) => {
        if (!Array.isArray(value)) return object(value, pointer);
        if (!/^(0|[1-9][0-9]*)$/u.test(part) || Number(part) >= value.length)
          throw new Error('Invalid array index ' + pointer);
        return value;
      };
      let cursor: unknown = doc;
      for (const part of parts) {
        const node = container(cursor, part);
        if (!Object.hasOwn(node, part))
          throw new Error('Missing field ' + pointer);
        cursor = Array.isArray(node) ? node[Number(part)] : node[part];
      }
      const parent = container(cursor, key);
      const value = Array.isArray(parent) ? parent[Number(key)] : parent[key];
      if (!Object.hasOwn(parent, key) || !matches(value))
        throw new Error('Missing or mistyped field ' + pointer);
      if (
        doc === next &&
        (type !== 'boolean' || original !== value) &&
        ((typeof value === 'number' &&
          ((typeof min === 'number' && value < min) ||
            (typeof max === 'number' && value > max))) ||
          (Array.isArray(values) &&
            !values.some((choice) => isDeepStrictEqual(choice, value))))
      )
        throw new Error('Outside allowed values for ' + pointer);
      if (doc === initial) original = value;
      Reflect.deleteProperty(parent, key);
    }
  }
  if (next && !isDeepStrictEqual(initial, next))
    throw new Error('Protected setting changed');
}
