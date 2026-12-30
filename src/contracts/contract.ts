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

import type { JsonSchema } from './json.js';
import { object, string, unknownKeys, freezeSnapshot } from '../shared/json.js';
import { validateSchemaDefinition } from '../shared/schema.js';

/** A public abstract plugin type, independent of implementation and configuration. */
export interface PluginContract {
  readonly id: string;
  /** Opt in to validated candidate comparisons for artifact-based selection. */
  readonly selectionEvidence?: 'artifact-decision';
  readonly input_schema: JsonSchema;
  readonly output_schema: JsonSchema;
}

/** Check and copy declarations so callers cannot add implementation-specific IO fields. */
export function defineContract(value: unknown): PluginContract {
  const source = object(value, 'plugin contract');
  unknownKeys(
    source,
    ['id', 'input_schema', 'output_schema', 'selectionEvidence'],
    'plugin contract',
  );
  const id = string(source.id, 'plugin contract.id');
  const { selectionEvidence } = source;
  if (
    selectionEvidence !== undefined &&
    selectionEvidence !== 'artifact-decision'
  )
    throw new Error(`${id}.selectionEvidence must be artifact-decision`);
  const schema = (value: unknown, label: string): JsonSchema => {
    const result = typeof value === 'boolean' ? value : object(value, label);
    validateSchemaDefinition(result, label);
    return structuredClone(result);
  };
  return freezeSnapshot<PluginContract>({
    id,
    ...(selectionEvidence === undefined ? {} : { selectionEvidence }),
    input_schema: schema(source.input_schema, `${id}.input_schema`),
    output_schema: schema(source.output_schema, `${id}.output_schema`),
  });
}
