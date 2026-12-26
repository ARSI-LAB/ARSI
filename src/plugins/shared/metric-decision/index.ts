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

import type {
  JsonObject,
  JsonSchema,
  RuntimeContext,
} from '../../../contracts/index.js';
import { object, canonical, string } from '../../../shared/json.js';
import { parseConfig, validate } from '../../../shared/schema.js';
import {
  measurementItemsSchema,
  recordSchema,
} from '../../../contracts/models/measurement.js';

type ConstraintCheck = {
  prerequisite: boolean;
  metric: string;
  statistic: string | null;
  definitionRef: string;
  min: number | null;
  max: number | null;
  exclusiveMax?: boolean;
  incumbentValue: number;
  candidateValue: number;
  passed: boolean;
};
type MetricDecision = {
  kind: 'metric-decision';
  measurementRefs: string[];
  itemId: string | null;
  metric: string;
  statistic: string | null;
  direction: 'maximize' | 'minimize';
  definitionRef: string;
  incumbentValue: number;
  candidateValue: number | null;
  minRelativeImprovement: number;
  constraints: ConstraintCheck[];
  accepted: boolean;
  tieBreak: 'retain-incumbent' | 'prefer-candidate';
  reason: string;
};
const ref = { type: 'string', minLength: 1 };
const statistic = { enum: ['mean', 'p50', 'p95', 'p99', null] };
const bound = { type: ['number', 'null'] };
const checks = {
  type: 'array',
  items: recordSchema(
    {
      prerequisite: { type: 'boolean' },
      metric: ref,
      statistic,
      definitionRef: ref,
      min: bound,
      max: bound,
      exclusiveMax: { type: 'boolean' },
      incumbentValue: { type: 'number' },
      candidateValue: { type: 'number' },
      passed: { type: 'boolean' },
    },
    [
      'prerequisite',
      'metric',
      'statistic',
      'definitionRef',
      'min',
      'max',
      'incumbentValue',
      'candidateValue',
      'passed',
    ],
  ),
};
export const metricDecisionSchema: JsonSchema = recordSchema({
  kind: { const: 'metric-decision' },
  measurementRefs: { type: 'array', minItems: 2, maxItems: 2, items: ref },
  itemId: { type: ['string', 'null'] },
  metric: ref,
  statistic,
  direction: { enum: ['maximize', 'minimize'] },
  definitionRef: ref,
  incumbentValue: { type: 'number' },
  candidateValue: bound,
  minRelativeImprovement: { type: 'number', minimum: 0, exclusiveMaximum: 1 },
  constraints: checks,
  accepted: { type: 'boolean' },
  tieBreak: { enum: ['retain-incumbent', 'prefer-candidate'] },
  reason: { type: 'string' },
});

async function point(
  measurement: JsonObject,
  itemId: string | null,
  context: RuntimeContext,
): Promise<JsonObject> {
  if (itemId === null) return measurement;
  const list = await context.artifacts.readJson(string(measurement.itemsRef));
  validate(measurementItemsSchema, list, 'Measurement items');
  const items = object(list).items;
  if (!Array.isArray(items)) throw new Error('Expected Measurement items');
  const selected = items.map((v) => object(v)).filter((v) => v.id === itemId);
  if (selected.length !== 1 || object(selected[0]!.subject).id !== itemId)
    throw new Error('Decision workload point mismatch');
  return selected[0]!;
}
function metricValue(
  point: JsonObject,
  metric: string,
  statistic: string | null,
  definitionRef: string,
): number {
  const entry = object(
    object(point.metrics)[metric],
    `Decision metric ${metric}`,
  );
  if (entry.status !== 'available' || entry.definitionRef !== definitionRef)
    throw new Error('Decision metric definition mismatch');
  const value = object(entry.value);
  if ((value.kind === 'scalar') !== (statistic === null))
    throw new Error('Decision metric statistic mismatch');
  const number =
    value.kind === 'scalar' ? value.value : value[string(statistic)];
  if (typeof number !== 'number' || !Number.isFinite(number))
    throw new Error('Decision metric value unavailable');
  return number;
}

/** Validate feedback against its real measurement; never accept caller-supplied scores. */
export async function readDecisionFeedback(
  measurementRef: string,
  decisionRef: string,
  candidateRef: string,
  context: RuntimeContext,
): Promise<{
  loss: number;
  constraints: number[];
  identity: JsonObject;
  comparisonKey: string;
}> {
  const decision = parseConfig<MetricDecision>(
    metricDecisionSchema,
    await context.artifacts.readJson(decisionRef),
    'Metric decision',
  );
  if (decision.measurementRefs[1] !== measurementRef)
    throw new Error('Decision candidate measurement mismatch');
  const measurement = await context.readMeasurement(measurementRef);
  if (
    measurement.ref !== measurementRef ||
    measurement.experimentId !== context.experimentId ||
    measurement.candidateRef !== candidateRef
  )
    throw new Error('Decision measurement ownership or candidate mismatch');
  if (measurement.status !== 'succeeded' || measurement.coverage !== 'complete')
    throw new Error('Decision requires a complete successful measurement');
  const selected = await point(measurement, decision.itemId, context);
  if (selected.status !== 'succeeded' || selected.coverage !== 'complete')
    throw new Error('Decision requires a complete successful point');
  if (decision.candidateValue === null)
    throw new Error('Decision feedback requires an available objective');
  if (
    metricValue(
      selected,
      decision.metric,
      decision.statistic,
      decision.definitionRef,
    ) !== decision.candidateValue
  )
    throw new Error('Decision objective does not match measurement');
  const constraints: number[] = [];
  for (const check of decision.constraints) {
    if (check.min === null && check.max === null)
      throw new Error('Decision constraint requires a bound');
    if (check.min !== null && check.max !== null && check.min > check.max)
      throw new Error('Decision constraint bounds conflict');
    if (
      metricValue(
        selected,
        check.metric,
        check.statistic,
        check.definitionRef,
      ) !== check.candidateValue
    )
      throw new Error('Decision constraint does not match measurement');
    if (check.min !== null) constraints.push(check.min - check.candidateValue);
    if (check.max !== null)
      constraints.push(
        check.exclusiveMax && check.candidateValue === check.max
          ? Number.EPSILON
          : check.candidateValue - check.max,
      );
  }
  return {
    loss:
      decision.direction === 'maximize'
        ? -decision.candidateValue
        : decision.candidateValue,
    constraints,
    comparisonKey: canonical({
      run: string(measurement.comparisonKey),
      point: string(selected.comparisonKey),
    }),
    identity: {
      metric: decision.metric,
      statistic: decision.statistic,
      direction: decision.direction,
      itemId: decision.itemId,
      definitionRef: decision.definitionRef,
      constraints: decision.constraints.map((c) => ({
        prerequisite: c.prerequisite,
        metric: c.metric,
        statistic: c.statistic,
        definitionRef: c.definitionRef,
        min: c.min,
        max: c.max,
        ...(c.exclusiveMax ? { exclusiveMax: true } : {}),
      })),
    },
  };
}
