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

import { parseDocument } from 'yaml';
import { isDeepStrictEqual } from 'node:util';
import { object } from './native-block.js';
type Table = Record<string, unknown>;
export const decoder = new TextDecoder('utf-8', {
  fatal: true,
  ignoreBOM: true,
});
export const namePattern = /^[a-zA-Z0-9][\w.-]*$/u;
export function json(text: string) {
  const doc = parseDocument(text, {
    schema: 'json',
    uniqueKeys: true,
    logLevel: 'silent',
  });
  if (doc.errors.length || doc.warnings.length)
    throw new TypeError('Ambiguous native registry JSON');
  const data: unknown = doc.toJS({ maxAliasCount: 0 });
  if (!object(data) || !isDeepStrictEqual(data, JSON.parse(text)))
    throw new TypeError('Expected a native registry object');
  return { data, doc };
}
export function group(data: Table, key: string): Table {
  if (!Object.hasOwn(data, key)) return {};
  const value = data[key];
  if (!object(value)) throw new TypeError('Expected a native registry table');
  return value;
}
