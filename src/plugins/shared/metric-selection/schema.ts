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

import type { JsonSchema, JsonObject } from '../../../contracts/index.js';
import { recordSchema } from '../../../contracts/models/measurement.js';

export type MetricStatistic = 'mean' | 'p50' | 'p95' | 'p99';
export type MetricConstraint = {
  metric: string;
  prerequisite?: boolean;
  statistic?: MetricStatistic;
  exclusiveMax?: boolean;
} & ({ min: number; max?: number } | { min?: number; max: number });
export type MetricSelectorConfig = {
  metric?: string;
  direction?: 'maximize' | 'minimize';
  itemId?: string;
  statistic?: MetricStatistic;
  constraints?: MetricConstraint[];
  minRelativeImprovement?: number;
  tieBreak?: 'retain-incumbent' | 'prefer-candidate';
};
export type ResolvedMetricSelectorConfig = MetricSelectorConfig &
  Required<
    Pick<
      MetricSelectorConfig,
      | 'metric'
      | 'direction'
      | 'constraints'
      | 'minRelativeImprovement'
      | 'tieBreak'
    >
  >;

const statisticSchema: JsonObject = { enum: ['mean', 'p50', 'p95', 'p99'] };
const refSchema: JsonObject = { type: 'string', minLength: 1 };
const constraintSchema: JsonObject = {
  ...recordSchema(
    {
      metric: refSchema,
      prerequisite: { type: 'boolean' },
      statistic: statisticSchema,
      min: { type: 'number' },
      max: { type: 'number' },
      exclusiveMax: { type: 'boolean' },
    },
    ['metric'],
  ),
  anyOf: [{ required: ['min'] }, { required: ['max'] }],
};
export const configSchema: JsonSchema = recordSchema(
  {
    metric: { type: 'string', minLength: 1, default: 'successRate' },
    direction: { enum: ['maximize', 'minimize'], default: 'maximize' },
    itemId: refSchema,
    statistic: statisticSchema,
    constraints: { type: 'array', items: constraintSchema, default: [] },
    minRelativeImprovement: {
      type: 'number',
      minimum: 0,
      exclusiveMaximum: 1,
      default: 0,
    },
    tieBreak: {
      enum: ['retain-incumbent', 'prefer-candidate'],
      default: 'retain-incumbent',
    },
  },
  [],
);
