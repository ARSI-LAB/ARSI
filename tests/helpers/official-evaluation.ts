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
  agentbenchContract,
  type JsonObject,
  type OperationDefinition,
  type EvaluationProtocol,
} from '../../src/contracts/index.js';
import { object, string, strings } from '../../src/shared/json.js';
import { measurementFixture } from './manager-fixture.js';
export function protocol(): EvaluationProtocol {
  return {
    evaluator: { plugin: 'reference.judge', config: {} },
    dataset: { id: 'synthetic', version: '1' },
    splits: { train: ['t1'], validation: ['v1', 'v2'], test: ['h1'] },
    scoring: { rule: 'mean', metric: 'score', range: [0, 1] },
    acceptance: {
      rule: 'strict-improvement',
      direction: 'maximize',
      ties: 'keep',
    },
    coverage: { repeats: 1, missing: 'block' },
    feedback: ['incumbentRef'],
  };
}
export function judge(
  calls: string[][],
  scores: number[] | ((ref: string) => number[]) = [1, 0.5],
  mutate?: (data: JsonObject, items: JsonObject[]) => void,
): OperationDefinition {
  return {
    id: 'reference.judge',
    contract: agentbenchContract,
    configSchema: { type: 'object' },
    async create() {
      return {
        async execute(raw, ctx) {
          const { candidateRef, taskIds } = object(raw);
          const ids = strings(taskIds);
          calls.push(ids);
          const base = await measurementFixture(ctx);
          const template = object(
            await ctx.artifacts.readJson(string(base.itemsRef)),
          );
          if (!Array.isArray(template.items)) throw new Error('items');
          const item = object(template.items[0]);
          const candidate = await ctx.readCandidate(string(candidateRef));
          const values = ids.map((_, i) =>
            candidate.parentRef
              ? (typeof scores === 'function' ? scores(candidate.ref) : scores)[
                  i
                ]!
              : 0.5,
          );
          function metric(score: number) {
            return {
              score: {
                ...object(object(base.metrics).score),
                value: { kind: 'scalar', value: score },
              },
            };
          }
          const items = ids.map((id, i) => ({
            ...item,
            id,
            subject: { ...object(item.subject), id },
            metrics: metric(values[i]!),
          }));
          const measurement = {
            ...base,
            candidateRef,
            metrics: metric(values.reduce((a, b) => a + b) / ids.length),
          };
          mutate?.(measurement, items);
          return {
            measurementRef: await ctx.recordMeasurement({
              ...measurement,
              itemsRef: await ctx.artifacts.putJson({ ...template, items }),
            }),
          };
        },
        async dispose() {},
      };
    },
  };
}
