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

import type { RuntimeContext, JsonObject } from '../../../contracts/index.js';
import {
  measurementItemsSchema,
  metricDefinitionSchema,
} from '../../../contracts/models/measurement.js';
import { object, string } from '../../../shared/json.js';
import { validate } from '../../../shared/schema.js';
import type {
  MetricConstraint,
  ResolvedMetricSelectorConfig,
} from './schema.js';
export function assertComparable(
  before: JsonObject,
  after: JsonObject,
  label: string,
): void {
  if (
    before.status !== 'succeeded' ||
    after.status !== 'succeeded' ||
    before.coverage !== 'complete' ||
    after.coverage !== 'complete' ||
    typeof before.comparisonKey !== 'string' ||
    !before.comparisonKey ||
    before.comparisonKey !== after.comparisonKey
  )
    throw new Error(`${label} are not complete and comparable`);
}
export async function scope(
  services: RuntimeContext,
  measurement: JsonObject,
  itemId: string | undefined,
): Promise<JsonObject> {
  if (itemId === undefined) return measurement;
  const list = await services.artifacts.readJson(string(measurement.itemsRef));
  validate(measurementItemsSchema, list, 'Measurement item list');
  const items = object(list).items;
  if (!Array.isArray(items))
    throw new Error('Measurement item list must contain items');
  const matches = items
    .map((value) => object(value))
    .filter((item) => item.id === itemId);
  if (matches.length !== 1)
    throw new Error(`Measurement must contain exactly one item ${itemId}`);
  const item = matches[0]!;
  const subject = object(item.subject);
  if (subject.id !== itemId)
    throw new Error('Measurement point subject does not match its item ID');
  return item;
}
export async function comparableValues(
  services: RuntimeContext,
  before: JsonObject,
  after: JsonObject,
  metricId: string,
  statistic: string | undefined,
): Promise<{ before: number; after: number; definitionRef: string }> {
  const first = object(before.metrics),
    second = object(after.metrics);
  if (!Object.hasOwn(first, metricId) || !Object.hasOwn(second, metricId))
    throw new Error(`Metric ${metricId} is unavailable in the selected scope`);
  const a = object(first[metricId]),
    b = object(second[metricId]);
  if (
    a.status !== 'available' ||
    b.status !== 'available' ||
    typeof a.definitionRef !== 'string' ||
    a.definitionRef !== b.definitionRef
  )
    throw new Error(
      `Missing or incompatible metric definition for ${metricId}`,
    );
  const definitionRef = a.definitionRef;
  const definition = await services.artifacts.readJson(definitionRef);
  validate(metricDefinitionSchema, definition, 'Metric definition');
  const spec = object(definition);
  if (spec.id !== metricId)
    throw new Error('Metric definition ID does not match the selected metric');
  const number = (metric: JsonObject): number => {
    const value = object(metric.value);
    if (value.kind !== spec.valueKind)
      throw new Error('Metric value kind does not match its definition');
    if (value.kind === 'scalar' && statistic !== undefined)
      throw new Error('Scalar metric does not accept a distribution statistic');
    if (value.kind === 'distribution' && statistic === undefined)
      throw new Error('Distribution metric requires an explicit statistic');
    const n = value.kind === 'scalar' ? value.value : value[string(statistic)];
    if (typeof n !== 'number' || !Number.isFinite(n))
      throw new Error(`Metric ${metricId} value unavailable`);
    return n;
  };
  return { before: number(a), after: number(b), definitionRef };
}
export type MetricCheck = JsonObject & {
  incumbentValue: number;
  candidateValue: number;
  min: number | null;
  max: number | null;
  passed: boolean;
};
/** The selector and scripted Policy cases must agree at strict cutoffs. */
export function metricPreference(
  config: ResolvedMetricSelectorConfig,
  before: number,
  after: number | null,
): { improved: boolean; preferTie: boolean } {
  if (config.minRelativeImprovement > 0 && before <= 0)
    throw new Error('Relative improvement requires a positive incumbent value');
  const required = before * config.minRelativeImprovement;
  return {
    improved:
      after !== null &&
      (config.direction === 'minimize'
        ? after < before - required
        : after > before + required),
    preferTie:
      config.tieBreak === 'prefer-candidate' &&
      config.minRelativeImprovement === 0 &&
      after === before,
  };
}

export function satisfiesMetricConstraint(
  value: number,
  constraint: MetricConstraint,
): boolean {
  return (
    (constraint.min === undefined || value >= constraint.min) &&
    (constraint.max === undefined ||
      (constraint.exclusiveMax
        ? value < constraint.max
        : value <= constraint.max))
  );
}

export async function metricChecks(
  services: RuntimeContext,
  before: JsonObject,
  after: JsonObject,
  constraints: MetricConstraint[],
): Promise<MetricCheck[]> {
  const checks: MetricCheck[] = [];
  for (const constraint of constraints) {
    const values = await comparableValues(
      services,
      before,
      after,
      constraint.metric,
      constraint.statistic,
    );
    const min = constraint.min ?? null,
      max = constraint.max ?? null;
    checks.push({
      metric: constraint.metric,
      prerequisite: constraint.prerequisite ?? false,
      statistic: constraint.statistic ?? null,
      definitionRef: values.definitionRef,
      min,
      max,
      exclusiveMax: constraint.exclusiveMax ?? false,
      incumbentValue: values.before,
      candidateValue: values.after,
      passed: satisfiesMetricConstraint(values.after, constraint),
    });
  }
  return checks;
}
