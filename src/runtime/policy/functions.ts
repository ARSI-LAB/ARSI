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

import type { JsonValue, JsonObject } from '../../contracts/index.js';
class ProtocolError extends Error {
  constructor(path: string, message: string) {
    super(`${path}: ${message}`);
  }
}
function isPlainObject(value: unknown): value is JsonObject {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function array(value: JsonValue): JsonValue[] {
  if (!Array.isArray(value))
    throw new ProtocolError('expression', 'data function requires an array');
  return value;
}
function property(
  value: JsonValue,
  key: JsonValue,
  fallback: JsonValue,
): JsonValue {
  if (Array.isArray(value)) {
    if (typeof key !== 'number' || !Number.isSafeInteger(key) || key < 0)
      throw new ProtocolError(
        'expression.get',
        'array index must be a nonnegative integer',
      );
    return key < value.length ? value[key]! : fallback;
  }
  if (
    !isPlainObject(value) ||
    typeof key !== 'string' ||
    ['__proto__', 'prototype', 'constructor'].includes(key)
  )
    throw new ProtocolError(
      'expression.get',
      'requires an object and safe string key',
    );
  return Object.hasOwn(value, key) ? value[key]! : fallback;
}

/** Closed, side-effect-free data operations; never calls values supplied by a Policy. */
export function evaluateDataFunction(
  name: string,
  args: readonly JsonValue[],
): JsonValue {
  const [first, second, third] = args;
  switch (name) {
    case 'get':
      return property(first!, second!, third!);
    case 'length':
    case 'size':
      return array(first!).length;
    case 'flatten':
      return array(first!).flatMap((item) => array(item));
    case 'compact':
      return array(first!).filter((value) => value !== null);
    case 'append':
      return [...array(first!), second!];
    case 'concat':
      if (Array.isArray(first) && Array.isArray(second))
        return [...first, ...second];
      if (
        (typeof first === 'string' &&
          (typeof second === 'string' || Number.isFinite(second))) ||
        (typeof second === 'string' && Number.isFinite(first))
      )
        return `${first}${second}`;
      throw new ProtocolError(
        'expression.concat',
        'requires two arrays, two strings, or a string and a finite number',
      );
    case 'pluck':
      return array(first!).map((value) => property(value, second!, null));
    case 'some':
      return array(first!).some(
        (value) => property(value, second!, null) === third,
      );
    case 'range': {
      if (
        typeof first !== 'number' ||
        typeof second !== 'number' ||
        !Number.isSafeInteger(first) ||
        !Number.isSafeInteger(second) ||
        second < first
      )
        throw new ProtocolError(
          'expression.range',
          'requires ordered safe integer bounds',
        );
      return Array.from(
        { length: second - first },
        (_, offset) => first + offset,
      );
    }
    default:
      throw new ProtocolError('expression', `unsupported function ${name}`);
  }
}
