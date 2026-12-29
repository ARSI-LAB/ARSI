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
  ItemStatistics,
  MetricAnalyzerOutput,
} from '../../../contracts/index.js';
import {
  measurementItemsSchema,
  validateMeasurement,
} from '../../../contracts/models/measurement.js';
import { object, string } from '../../../shared/json.js';
import { validate } from '../../../shared/schema.js';
import { assertComparable, scope, comparableValues } from './measurements.js';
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

/** Keep the original order for paired differences, even when group sizes differ. */
export async function loadGroups(
  ctx: RuntimeContext,
  base: string[],
  trial: string[],
  itemId?: string,
) {
  const refs = [...base, ...trial],
    split = base.length;
  if (new Set(refs).size !== refs.length)
    throw new Error('Repeated analysis requires distinct measurements');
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
  const points = await Promise.all(runs.map((r) => scope(ctx, r, itemId)));
  const anchor = points[0]!;
  if (itemId)
    for (const p of points) {
      assertComparable(anchor, p, 'Repeated points');
      if (object(anchor.subject).kind !== object(p.subject).kind)
        throw new Error('Repeated point subject kinds differ');
    }

  return { runs, points, split };
}

/** Failed prerequisites may exclude the challenger before its objective is read. */
export async function analyzeGroups(
  ctx: RuntimeContext,
  group: Awaited<ReturnType<typeof loadGroups>>,
  metric: string,
  sign: number,
  statistic?: string,
  itemMetric?: string,
): Promise<MetricAnalyzerOutput & { definitionRef: string }> {
  const { runs, points, split } = group;
  const objectives = await Promise.all(
    points.map((p) => comparableValues(ctx, points[0]!, p, metric, statistic)),
  );
  const samples = objectives.map((o, i) => ({
    ref: string(runs[i]!.ref),
    value: o.after,
  }));
  return {
    definitionRef: objectives[0]!.definitionRef,
    statistics: statistics(samples.slice(0, split), samples.slice(split), sign),
    items: itemMetric
      ? await itemDetails(
          ctx,
          runs,
          split,
          itemMetric,
          sign,
          samples.map((s) => s.value),
        )
      : [],
  };
}
