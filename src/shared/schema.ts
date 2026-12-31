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
import { digest } from './json.js';
import type { JsonObject, JsonSchema } from '../contracts/index.js';
const ajv = new Ajv.default({
  allErrors: true,
  strict: false,
  useDefaults: true,
});
const resolved = new Ajv.default({ allErrors: true, strict: false });
/** A valid Schema rejected a value. Schema compilation errors propagate separately. */
export class SchemaValidationError extends Error {}
export function validateSchemaDefinition(
  schema: JsonSchema,
  label: string,
): void {
  if (!ajv.validateSchema(schema))
    throw new Error(`${label}: invalid JSON Schema: ${ajv.errorsText()}`);
}
export function compileSchema(
  schema: JsonSchema,
  label: string,
): (value: unknown) => void {
  return compile(ajv, schema, label);
}
function compile(
  compiler: typeof ajv,
  schema: JsonSchema,
  label: string,
): (value: unknown) => void {
  const existing =
    typeof schema === 'object' && typeof schema.$id === 'string'
      ? compiler.getSchema(schema.$id)
      : undefined;
  if (existing && digest(existing.schema) !== digest(schema))
    throw new Error(
      `Conflicting Schema identity: ${typeof schema === 'object' ? schema.$id : ''}`,
    );
  const check = existing ?? compiler.compile(schema);
  return (value) => {
    if (check(value)) return;
    const errors = check.errors?.map((error) =>
      error.keyword === 'additionalProperties'
        ? {
            ...error,
            message: `${error.message}: ${JSON.stringify(error.params.additionalProperty)}`,
          }
        : error,
    );
    throw new SchemaValidationError(`${label}: ${compiler.errorsText(errors)}`);
  };
}
export function validate(
  schema: JsonSchema,
  value: unknown,
  label = 'value',
): void {
  compileSchema(schema, label)(value);
}

/** Configurations recorded in a Revision are complete. Validation must never inject defaults. */
export function validateResolved(
  schema: JsonSchema,
  value: unknown,
  label: string,
): void {
  compile(resolved, schema, label)(value);
}

/** The caller owns the Schema/type pairing; validation fills defaults on an owned copy. */
export function parseConfig<C extends JsonObject>(
  schema: JsonSchema,
  value: unknown,
  label = 'plugin config',
  check: typeof validateResolved = validate,
): C {
  const config: unknown = structuredClone(value);
  check(schema, config, label);
  return config as C;
}
