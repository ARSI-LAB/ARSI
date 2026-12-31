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

import Ajv from 'ajv';
import type { JsonObject, JsonSchema, JsonValue } from '../contracts/index.js';
import { object } from './json.js';

const matchers = new WeakMap<object, InstanceType<typeof Ajv.default>>();
const rootKey = 'urn:rsi:config-fields';
const escapePointer = (key: string): string =>
  key.replaceAll('~', '~0').replaceAll('/', '~1');

export function visitConfigValues(
  schema: JsonSchema,
  value: JsonValue,
  visit: (
    pointer: string,
    value: JsonValue | undefined,
    schema: JsonObject,
  ) => void,
  {
    pending,
    includeMissing = false,
  }: { pending?: ReadonlySet<string>; includeMissing?: boolean } = {},
): void {
  const root = typeof schema === 'boolean' ? {} : schema;
  const walk = (
    shape: JsonSchema,
    current: JsonValue | undefined,
    pointer: string,
    depth: number,
    schemaPointer: string,
  ): void => {
    if (depth > 32)
      throw new Error('Configuration Schema nesting exceeds 32 levels');
    if (typeof shape === 'boolean') return;
    if (typeof shape.$ref === 'string') {
      if (!shape.$ref.startsWith('#/'))
        throw new Error(
          'Configuration field declarations require resolved or local Schema references',
        );
      let referenced: JsonValue = root;
      for (const segment of shape.$ref.slice(2).split('/')) {
        referenced =
          object(referenced)[
            segment.replaceAll('~1', '/').replaceAll('~0', '~')
          ]!;
      }
      walk(
        typeof referenced === 'boolean' ? referenced : object(referenced),
        current,
        pointer,
        depth + 1,
        shape.$ref.slice(1),
      );
    }
    visit(pointer, current, shape);
    if (
      Array.isArray(current) &&
      shape.items !== undefined &&
      !Array.isArray(shape.items)
    ) {
      const items =
        typeof shape.items === 'boolean' ? shape.items : object(shape.items);
      current.forEach((item, index) =>
        walk(
          items,
          item,
          `${pointer}/${index}`,
          depth + 1,
          `${schemaPointer}/items`,
        ),
      );
    } else if (
      current !== null &&
      typeof current === 'object' &&
      !Array.isArray(current)
    ) {
      for (const [key, child] of Object.entries(
        object(shape.properties ?? {}),
      )) {
        if (includeMissing || Object.hasOwn(current, key))
          walk(
            typeof child === 'boolean' ? child : object(child),
            Object.hasOwn(current, key) ? current[key] : undefined,
            `${pointer}/${escapePointer(key)}`,
            depth + 1,
            `${schemaPointer}/properties/${escapePointer(key)}`,
          );
      }
    }
    for (const keyword of ['allOf', 'anyOf', 'oneOf']) {
      const branches = shape[keyword];
      if (!Array.isArray(branches)) continue;
      for (const [index, raw] of branches.entries()) {
        const branch = typeof raw === 'boolean' ? raw : object(raw);
        const branchPointer = `${schemaPointer}/${keyword}/${index}`;
        let matches = true;
        if (keyword !== 'allOf') {
          if (current === undefined) continue;
          let matcher = matchers.get(root);
          if (!matcher) {
            matcher = new Ajv.default({
              strict: false,
              allErrors: true,
            });
            matcher.addSchema(root, rootKey);
            matchers.set(root, matcher);
          }
          const check = matcher.getSchema(`${rootKey}#${branchPointer}`);
          if (!check) throw new Error(`Missing Schema branch ${branchPointer}`);
          // During discovery only, defer failures on pending values. Other
          // fields still discriminate branches. Normal traversal is strict.
          matches = check(current) === true;
          if (!matches && pending && check.errors)
            matches = check.errors.every(({ instancePath }) =>
              pending.has(pointer + instancePath),
            );
        }
        if (matches) walk(branch, current, pointer, depth + 1, branchPointer);
      }
    }
  };
  walk(schema, value, '', 0, '');
}

/** String resource declarations use the same branch and reference traversal as tunable parameters. */
export function visitConfigStrings(
  schema: JsonSchema,
  value: JsonValue,
  visit: (pointer: string, value: string, schema: JsonObject) => void,
): void {
  visitConfigValues(schema, value, (pointer, current, shape) => {
    if (typeof current === 'string') visit(pointer, current, shape);
  });
}

export function bindingReferences(
  schema: JsonSchema,
  config: JsonObject,
): Map<string, { reference: string; contracts: Set<string> }> {
  const references = new Map<
    string,
    { reference: string; contracts: Set<string> }
  >();
  visitConfigStrings(schema, config, (pointer, reference, field) => {
    const contract = field['x-rsi-binding'];
    if (typeof contract !== 'string') return;
    const previous = references.get(pointer);
    if (previous) previous.contracts.add(contract);
    else references.set(pointer, { reference, contracts: new Set([contract]) });
  });
  return references;
}
