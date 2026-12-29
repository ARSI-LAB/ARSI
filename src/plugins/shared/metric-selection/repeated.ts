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
  RuntimeContext,
  JsonObject,
  MetricSelectorOutput,
} from '../../../contracts/index.js';
import {
  metricSelectorContract,
  type RepeatedInput,
  type ItemStatistics,
} from '../../../contracts/plugin-types/selector-metrics.js';
import {
  measurementItemsSchema,
  validateMeasurement,
} from '../../../contracts/models/measurement.js';
import { object, string, json } from '../../../shared/json.js';
import { validate } from '../../../shared/schema.js';
import type { MetricComparison, MetricAcceptance } from './index.js';
import {
  assertComparable,
  scope,
  comparableValues,
  metricChecks,
  metricPreference,
} from './measurements.js';
import type { ResolvedMetricSelectorConfig } from './schema.js';
import { statistics } from './statistics.js';

async function itemDetails(
  ctx: RuntimeContext,
  runs: JsonObject[],
  split: number,
  metric: string,
  sign: number,
  values: number[],
): Promise<ItemStatistics[]> {
  const maps = await Promise.all(
    runs.map(async (run) => {
      const list = await ctx.artifacts.readJson(string(run.itemsRef));
      validate(measurementItemsSchema, list, 'Measurement items');
      const items = object(list).items;
      if (!Array.isArray(items)) throw new Error('Expected measurement items');
      const map = new Map<string, JsonObject>();
      for (const row of items) {
        const point = object(row),
          id = string(point.id);
        if (map.has(id) || object(point.subject).id !== id)
          throw new Error('Duplicate or mismatched item ID');
        map.set(id, point);
      }
      return map;
    }),
  );
  const first = maps[0]!;
  if (maps.some((m) => m.size !== first.size))
    throw new Error('Measurement item sets differ');
  const totals = runs.map(() => 0);
  const result: ItemStatistics[] = [];
  for (const [itemId, anchor] of first) {
    ctx.signal.throwIfAborted();
    const samples = await Promise.all(
      maps.map(async (m, i) => {
        const point = m.get(itemId);
        if (
          !point ||
          object(point.subject).kind !== object(anchor.subject).kind
        )
          throw new Error('Measurement item sets differ');
        assertComparable(anchor, point, 'Repeated items');
        const value = (
          await comparableValues(ctx, anchor, point, metric, undefined)
        ).after;
        totals[i] += value;
        return { ref: string(runs[i]!.ref), value };
      }),
    );
    result.push({
      itemId,
      ...statistics(samples.slice(0, split), samples.slice(split), sign),
      varianceShare: null,
      leaveOneOutDifference: null,
    });
  }
  const variance = result.reduce(
    (sum, r) => sum + (r.incumbent.variance ?? 0),
    0,
  );
  const n = result.length;
  // Only decompose an objective that matches the arithmetic item mean in every run.
  const additive =
    n > 1 &&
    totals.every(
      (t, i) =>
        Math.abs(t / n - values[i]!) <=
        1e-10 * Math.max(1, Math.abs(values[i]!)),
    );
  const delta = result.reduce(
    (sum, r) => sum + (r.paired?.meanDifference ?? 0),
    0,
  );
  for (const r of result) {
    if (variance > 0 && r.incumbent.variance !== null)
      r.varianceShare = r.incumbent.variance / variance;
    if (additive && r.paired)
      r.leaveOneOutDifference = (delta - r.paired.meanDifference) / (n - 1);
  }
  return result;
}

export function repeatGroups(
  input: RepeatedInput,
  config: ResolvedMetricSelectorConfig,
): { base: string[]; trial: string[]; refs: string[]; split: number } {
  const base = input.incumbentMeasurementRefs,
    trial = input.candidateMeasurementRefs ?? [];
  const refs = [...base, ...trial],
    split = base.length;
  if (new Set(refs).size !== refs.length)
    throw new Error('Repeated selection requires distinct measurements');
  if (input.itemMetric && config.itemId)
    throw new Error('itemMetric requires a run-level objective');
  return { base, trial, refs, split };
}

/** Compare complete groups in supplied pair order. A lone incumbent group is descriptive only. */
export async function selectRepeated(
  input: RepeatedInput,
  ctx: RuntimeContext,
  config: ResolvedMetricSelectorConfig,
  decide: (comparison: MetricComparison) => MetricAcceptance,
): Promise<MetricSelectorOutput> {
  const { base, trial, refs, split } = repeatGroups(input, config);
  const runs = await Promise.all(
    refs.map(async (ref) => {
      const run = await ctx.readMeasurement(ref);
      validateMeasurement(run);
      if (
        run.ref !== ref ||
        run.experimentId !== ctx.experimentId ||
        run.finishedAt === null
      )
        throw new Error(
          'Incomplete measurement or experiment ownership mismatch',
        );
      return run;
    }),
  );
  for (const [i, run] of runs.entries()) {
    if (run.candidateRef !== runs[i < split ? 0 : split]!.candidateRef)
      throw new Error('Mixed candidates within a repeat group');
    assertComparable(runs[0]!, run, 'Repeated measurements');
  }
  const points = await Promise.all(
    runs.map((r) => scope(ctx, r, config.itemId)),
  );
  const anchor = points[0]!;
  if (config.itemId)
    for (const p of points) {
      assertComparable(anchor, p, 'Repeated points');
      if (object(anchor.subject).kind !== object(p.subject).kind)
        throw new Error('Repeated point subject kinds differ');
    }
  const checks = async (prerequisite: boolean) => {
    const rules = config.constraints.filter(
      (c) => Boolean(c.prerequisite) === prerequisite,
    );
    // Validate every definition against the same anchor, then align constraint violations by pair.
    return Promise.all(points.map((p) => metricChecks(ctx, anchor, p, rules)));
  };
  const prerequisites = await checks(true);
  if (prerequisites.slice(0, split).some((row) => row.some((c) => !c.passed)))
    throw new Error('Incumbent does not satisfy metric prerequisites');
  const eligible = prerequisites.every((row) => row.every((c) => c.passed));
  const ordinary = eligible ? await checks(false) : [];
  const constraints = ordinary.slice(split, 2 * split).flatMap((row, i) =>
    row.map((c, j) => ({
      ...c,
      incumbentValue: ordinary[i]![j]!.candidateValue,
    })),
  );
  const feasible =
    eligible &&
    trial.length > 0 &&
    ordinary.slice(split).every((row) => row.every((c) => c.passed));
  const sign = config.direction === 'maximize' ? 1 : -1;
  const objectives = await Promise.all(
    points
      .slice(0, eligible ? points.length : split)
      .map((p) =>
        comparableValues(ctx, anchor, p, config.metric, config.statistic),
      ),
  );
  const samples = objectives.map((o, i) => ({ ref: refs[i]!, value: o.after }));
  const stats = statistics(samples.slice(0, split), samples.slice(split), sign);
  const incumbentValue = stats.incumbent.mean,
    candidateValue = stats.candidate?.mean ?? null;
  const minRelativeImprovement = config.minRelativeImprovement;
  const balanced = split === trial.length;
  const preference = balanced
    ? metricPreference(config, incumbentValue, candidateValue)
    : undefined;
  const choice = !trial.length
    ? { accepted: false, reason: 'Incumbent statistics only' }
    : !balanced
      ? {
          accepted: false,
          reason: 'Unpaired measurements, retain the incumbent',
        }
      : decide({
          eligible,
          feasible,
          improved: preference?.improved ?? false,
          incumbentValue,
          candidateValue,
          constraints,
          minRelativeImprovement,
        });
  const tie = Boolean(preference?.preferTie) && feasible && !choice.accepted;
  const accepted = choice.accepted || tie;
  const selectedMeasurementRefs = accepted ? trial : base;
  const items =
    input.itemMetric && eligible
      ? await itemDetails(
          ctx,
          runs,
          split,
          input.itemMetric,
          sign,
          samples.map((s) => s.value),
        )
      : undefined;
  const result = {
    accepted,
    candidateFeasible: feasible,
    selectedCandidateRef: runs[accepted ? split : 0]!.candidateRef,
    measurementRef: selectedMeasurementRefs[0]!,
    selectedMeasurementRefs,
    metric: config.metric,
    incumbentValue,
    candidateValue,
    selectedValue: accepted ? candidateValue! : incumbentValue,
    reason: tie ? 'Equal means satisfy the delivery threshold' : choice.reason,
    statistics: stats,
    ...(items ? { items } : {}),
  };
  const decision = {
    kind: 'repeated-metric-decision',
    input,
    config,
    definitionRef: objectives[0]!.definitionRef,
    prerequisites,
    ordinary,
    result,
  };
  json(decision);
  const output = {
    ...result,
    decisionRef: await ctx.artifacts.putJson(decision),
  };
  validate(metricSelectorContract.output_schema, output, 'Repeated selection');
  return output;
}
