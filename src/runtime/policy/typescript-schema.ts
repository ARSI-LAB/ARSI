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

import type ts from 'typescript';
import type { JsonObject } from '../../contracts/json.js';
import { canonical, object } from '../../shared/json.js';

export function configFromDefaults(value: unknown): JsonObject {
  const properties: JsonObject = {};
  for (const [key, entry] of Object.entries(object(value, 'config'))) {
    if (
      typeof entry !== 'number' &&
      typeof entry !== 'boolean' &&
      typeof entry !== 'string'
    )
      throw new Error(
        'config.' +
          key +
          ' requires a scalar default. Use configSchema for other values.',
      );
    properties[key] = { type: typeof entry, default: entry };
  }
  return { type: 'object', additionalProperties: false, properties };
}

function variants(type: ts.Type): readonly ts.Type[] {
  return type.isUnion() ? type.types : [type];
}

/** Generate only closed JSON shapes. An unsupported type must never weaken a saved contract. */
function schemaFor(
  t: typeof ts,
  checker: ts.TypeChecker,
  types: readonly ts.Type[],
  label: string,
): JsonObject {
  const visiting = new Set<ts.Type>();
  const flags = t.TypeFlags;
  function union(parts: readonly ts.Type[], path: string): JsonObject {
    if (!parts.length) throw new Error(path + ': expected a JSON type');
    if (parts.length === 1) return convert(parts[0], path);
    // A boolean is represented as a union of false and true by the checker.
    const boolean =
      parts.includes(checker.getFalseType()) &&
      parts.includes(checker.getTrueType());
    const unique = new Map<string, JsonObject>();
    for (const part of parts) {
      const schema =
        boolean && part.flags & flags.BooleanLiteral
          ? { type: 'boolean' }
          : convert(part, path);
      unique.set(canonical(schema), schema);
    }
    const choices = [...unique.keys()].sort().map((key) => unique.get(key)!);
    if (choices.length === 1) return choices[0];
    return choices.every((s) => s.type === 'object')
      ? { type: 'object', anyOf: choices }
      : { anyOf: choices };
  }
  function convert(type: ts.Type, path: string): JsonObject {
    if (type.isUnion()) return union(type.types, path);
    if (type.isStringLiteral() || type.isNumberLiteral())
      return { const: type.value };
    if (type.flags & flags.BooleanLiteral)
      return { const: type === checker.getTrueType() };
    if (type.flags & flags.String) return { type: 'string' };
    if (type.flags & flags.Number) return { type: 'number' };
    if (type.flags & flags.Null) return { type: 'null' };
    if (visiting.has(type))
      throw new Error(path + ': recursive types require an explicit Schema');
    visiting.add(type);
    try {
      if (checker.isArrayType(type)) {
        return {
          type: 'array',
          items: convert(type.getNumberIndexType()!, path + '[]'),
        };
      }
      if (
        !(type.flags & flags.Object) ||
        type.isClass() ||
        checker.isTupleType(type) ||
        type.getCallSignatures().length ||
        type.getConstructSignatures().length ||
        checker.getIndexInfosOfType(type).length ||
        type.getProperties().some((p) => p.name.startsWith('__@'))
      ) {
        throw new Error(
          path +
            ': cannot infer a JSON Schema for ' +
            checker.typeToString(type) +
            '. Supply an explicit Schema.',
        );
      }
      const properties: JsonObject = {};
      const required: string[] = [];
      for (const prop of type.getProperties()) {
        const optional = !!(prop.flags & t.SymbolFlags.Optional);
        const members = variants(checker.getTypeOfSymbol(prop)).filter(
          (v) => !optional || !(v.flags & flags.Undefined),
        );
        if (!optional) required.push(prop.name);
        if (members.length)
          properties[prop.name] = union(members, path + '.' + prop.name);
      }
      return {
        type: 'object',
        properties,
        required: required.sort(),
        additionalProperties: false,
      };
    } finally {
      visiting.delete(type);
    }
  }
  return union(types, label);
}

/** Read the actual run signature, before transpilation erases types. Preserve explicitly locked declarations. */
export function inferPolicyFields(
  t: typeof ts,
  program: ts.Program,
  sdk: string,
  run: ts.Node,
  fields: JsonObject,
): void {
  const checker = program.getTypeChecker();
  const signature = checker.getTypeAtLocation(run).getCallSignatures()[0];
  if (!signature) throw new Error('Expected a callable Policy run');
  const state = signature.getParameters()[1];
  if (state && fields.stateSchema === undefined) {
    const states = variants(checker.getTypeOfSymbol(state)).filter(
      (v) => !(v.flags & t.TypeFlags.Undefined),
    );
    fields.stateSchema = schemaFor(t, checker, states, 'run.state');
  }
  if (fields.checkpoints !== undefined && fields.outputSchema !== undefined)
    return;
  const result = checker.getAwaitedType(signature.getReturnType());
  if (!result) throw new Error('Cannot infer Policy run result');
  const outputs: ts.Type[] = [];
  const names = new Set<string>();
  for (const part of variants(result)) {
    const symbol = part.getSymbol();
    if (
      symbol?.name !== 'Checkpoint' ||
      symbol.declarations?.[0]?.getSourceFile() !== program.getSourceFile(sdk)
    ) {
      outputs.push(part);
      continue;
    }
    if (fields.checkpoints !== undefined) continue;
    const marker = part.getProperties()[0];
    for (const name of variants(checker.getTypeOfSymbol(marker))) {
      if (!name.isStringLiteral())
        throw new Error(
          'Use a fixed checkpoint name or declare checkpoints explicitly',
        );
      names.add(name.value);
    }
  }
  fields.checkpoints ??= [...names].sort();
  if (fields.outputSchema === undefined) {
    if (!outputs.length)
      throw new Error(
        'Policy needs a final result or an explicit outputSchema',
      );
    fields.outputSchema = schemaFor(t, checker, outputs, 'run.output');
  }
}
