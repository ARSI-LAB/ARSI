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

import {
  OperationRejectedError,
  type JsonObject,
  type JsonSchema,
  type JsonValue,
} from '../../contracts/index.js';
import {
  reflectionParameterKeywords,
  type ReflectionParameterRules,
} from '../../contracts/runtime-evolution.js';
import { visitConfigValues } from '../../shared/config-fields.js';
import { secretField } from '../../shared/secrets.js';
import { errorText } from '../../shared/errors.js';
import { canonical, object } from '../../shared/json.js';
import { validate } from '../../shared/schema.js';
import { safeId } from '../storage/index.js';
import { assignPointer } from './resources.js';

export function parameterPath(binding: string): string {
  return 'parameters/' + safeId(binding) + '.json';
}

export function revisionParameterPaths(
  record: JsonObject,
  bindings?: ReadonlySet<string>,
): string[] {
  return Object.entries(object(record.targetRules ?? {}))
    .filter(
      ([binding, target]) =>
        (!bindings || bindings.has(binding)) &&
        (object(target).parameters !== undefined ||
          object(target).config !== undefined),
    )
    .map(([binding]) => parameterPath(binding));
}

export interface SelectedParameters {
  configSchema: JsonSchema;
  scalarPaths: string[];
  fields: JsonObject;
  values: JsonObject;
}

function scalar(value: JsonValue): boolean {
  return value === null || typeof value !== 'object';
}

/** Expose only field constraints in the manifest. The full plugin schema still validates the draft. */
function parameterSchema(
  pointer: string,
  shape: JsonObject,
  rule: JsonObject,
): JsonObject {
  const field = Object.fromEntries(
    Object.entries(shape).filter(([key]) =>
      reflectionParameterKeywords.includes(key),
    ),
  );
  if (
    (typeof rule.minimum === 'number' &&
      typeof field.minimum === 'number' &&
      rule.minimum < field.minimum) ||
    (typeof rule.maximum === 'number' &&
      typeof field.maximum === 'number' &&
      rule.maximum > field.maximum)
  )
    throw new Error(
      'Reflection parameter bounds must be within the plugin Schema: ' +
        pointer,
    );
  // Keep both assertions when a constraint like a pattern or an enum is refined.
  if (
    Object.keys(rule).some(
      (key) =>
        key !== 'minimum' && key !== 'maximum' && Object.hasOwn(field, key),
    )
  )
    return { allOf: [field, rule] };
  return { ...field, ...rule };
}

interface TunableField {
  shape: JsonObject;
  value: JsonValue | undefined;
}

function overlaps(a: string, b: string): boolean {
  return a === b || a.startsWith(b + '/') || b.startsWith(a + '/');
}

function protectedName(key: string): boolean {
  return (
    secretField.test(key) ||
    /^(env|environment|budget|limits|maxModelCalls|agentRef)$/i.test(key)
  );
}

function containsProtectedValue(value: JsonValue | undefined): boolean {
  if (typeof value === 'string') return /\$\{[A-Z_][A-Z_0-9]*\}/i.test(value);
  return (
    !!value &&
    typeof value === 'object' &&
    Object.entries(value).some(
      ([key, child]) => protectedName(key) || containsProtectedValue(child),
    )
  );
}

/** Only expose entire subtrees that can be replaced without exposing protected children. */
function tunableFields(
  schema: JsonSchema,
  config: JsonObject,
): Map<string, TunableField> {
  const fields = new Map<string, TunableField>();
  const protectedPaths = new Set<string>();
  visitConfigValues(
    schema,
    config,
    (pointer, value, shape) => {
      if (
        shape['x-rsi-path'] !== undefined ||
        shape['x-rsi-binding'] !== undefined
      )
        protectedPaths.add(pointer);
      if (pointer && shape['x-rsi-tunable'] === true)
        fields.set(pointer, { shape, value });
    },
    { includeMissing: true },
  );
  for (const [pointer, { value }] of fields) {
    if (
      pointer.split('/').some(protectedName) ||
      containsProtectedValue(value) ||
      [...protectedPaths].some((path) => overlaps(path, pointer))
    )
      fields.delete(pointer);
  }
  return fields;
}

export function defaultConfigPaths(
  schema: JsonSchema,
  config: JsonObject,
): string[] {
  const paths = [...tunableFields(schema, config).keys()];
  return paths.filter(
    (path) => !paths.some((parent) => path.startsWith(parent + '/')),
  );
}

export function selectParameters(
  schema: JsonSchema,
  config: JsonObject,
  rules: ReflectionParameterRules,
  configPaths: readonly string[] = [],
): SelectedParameters {
  const fields: JsonObject = {},
    values: JsonObject = {};
  const available = tunableFields(schema, config);
  const scalarPaths = Object.keys(rules);
  for (const pointer of [...scalarPaths, ...configPaths]) {
    if (Object.keys(fields).some((other) => overlaps(other, pointer)))
      throw new Error('Overlapping Reflection configuration paths: ' + pointer);
    const selected = available.get(pointer);
    if (!selected)
      throw new Error(
        'Expected an unprotected x-rsi-tunable parameter or configuration field: ' +
          pointer,
      );
    const { shape, value } = selected;
    const rule = rules[pointer];
    if (rule && (value === undefined || !scalar(value)))
      throw new Error(
        'Expected a configured scalar x-rsi-tunable parameter: ' + pointer,
      );
    const field = parameterSchema(pointer, shape, rule ?? {});
    if (value !== undefined) {
      validate(field, value, 'Current parameter ' + pointer);
      values[pointer] = value;
    }
    fields[pointer] = field;
  }
  return { configSchema: schema, fields, values, scalarPaths };
}

/** Apply edits to the caller's draft. A rejected draft must be discarded. */
export function applyParameterEdits(
  content: string,
  selected: SelectedParameters,
  config: JsonObject,
  binding?: string,
): boolean {
  try {
    const values = object(JSON.parse(content), 'parameter values');
    validate(
      {
        type: 'object',
        required: selected.scalarPaths,
        additionalProperties: false,
        properties: selected.fields,
      },
      values,
      'Reflection parameters',
    );
    if (canonical(values) === canonical(selected.values)) return false;
    const before = canonical(config);
    for (const pointer of Object.keys(selected.fields)) {
      const value = values[pointer];
      if (
        value !== undefined &&
        selected.scalarPaths.includes(pointer) &&
        !scalar(value)
      )
        throw new Error('Expected a scalar parameter: ' + pointer);
      assignPointer(config, pointer, value);
    }
    const draft = structuredClone(config);
    validate(selected.configSchema, config, 'Revised binding config');
    // Re-evaluate active Schema branches and check defaults added outside the grant.
    const available = tunableFields(selected.configSchema, config);
    for (const pointer of Object.keys(selected.fields)) {
      const field = available.get(pointer);
      if (!field)
        throw new Error('Changed or protected configuration field: ' + pointer);
      assignPointer(draft, pointer, field.value);
    }
    if (canonical(draft) !== canonical(config))
      throw new Error('Schema defaults changed unauthorized configuration');
    return before !== canonical(config);
  } catch (cause) {
    throw new OperationRejectedError(
      'Invalid Reflection parameter edit: ' +
        (binding ? binding + ' ' : '') +
        errorText(cause),
      { cause },
    );
  }
}
