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

import type { JsonObject } from './json.js';
/** Trusted evaluator configuration is resolved by the host, never from a Policy invocation. */
export type EvaluationProtocol = {
  evaluator: { plugin: string; config: JsonObject };
  dataset: { id: string; version: string };
  splits: { train: string[]; validation: string[]; test: string[] };
  scoring: { rule: 'mean'; metric: string; range: [number, number] };
  /** Always check the selected result. Optionally check every Nth distinct publication. */
  schedule?: 'final' | { every: number };
  coverage: { repeats: number; missing: 'block' };
  feedback?: ('candidateRef' | 'score')[];
};
const name = { type: 'string', minLength: 1 };
const names = { type: 'array', items: name, uniqueItems: true };
function fields(properties: JsonObject): JsonObject {
  return {
    type: 'object',
    additionalProperties: false,
    properties,
    required: Object.keys(properties),
  };
}
export const evaluationProtocolSchema = fields({
  evaluator: fields({ plugin: name, config: { type: 'object' } }),
  dataset: fields({ id: name, version: name }),
  splits: fields({
    train: names,
    validation: { ...names, minItems: 1 },
    test: names,
  }),
  scoring: fields({
    rule: { const: 'mean' },
    metric: name,
    range: {
      type: 'array',
      minItems: 2,
      maxItems: 2,
      items: { type: 'number' },
    },
  }),
  schedule: {
    oneOf: [
      { const: 'final' },
      fields({ every: { type: 'integer', minimum: 1, maximum: 2147483647 } }),
    ],
  },
  coverage: fields({
    repeats: { type: 'integer', minimum: 1, maximum: 2147483647 },
    missing: { const: 'block' },
  }),
  feedback: { ...names, items: { enum: ['candidateRef', 'score'] } },
});
evaluationProtocolSchema.required = [
  'evaluator',
  'dataset',
  'splits',
  'scoring',
  'coverage',
];
