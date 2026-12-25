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
  CandidateSummary,
  MeasurementSummary,
  ResultReference,
} from '../../api/observation-client.js';
import { comparableBaseline } from './experiment-summary.js';
import {
  scoreGroups,
  scorePoints,
  type ScoreGroup,
  type ScorePoint,
} from './charts/metric-data.js';

interface InferenceSummary {
  groups: ScoreGroup[];
  group: ScoreGroup;
  points: ScorePoint[];
  best: ScorePoint;
  measurement: MeasurementSummary;
  baselineValue: number | null;
  change: number | null;
}

/** Compare throughput only within one recorded definition, condition and coverage. */
export function inferenceSummary(
  measurements: MeasurementSummary[],
  candidates: CandidateSummary[],
  condition?: string,
): InferenceSummary | null {
  const groups = scoreGroups(measurements).filter(
    (group) =>
      group.name === 'outputThroughput' &&
      group.comparable &&
      scorePoints(measurements, group, 'value').some(
        (point) => point.value !== null,
      ),
  );
  const group = groups.find((item) => item.key === condition) ?? groups[0];
  if (!group) return null;
  const points = scorePoints(measurements, group, 'value');
  const best = points.reduce<(typeof points)[number] | null>(
    (best, point) =>
      point.value !== null && (best === null || point.value > best.value!)
        ? point
        : best,
    null,
  );
  if (!best) return null;
  const measurement = measurements.find(
    (item) => item.ref === best.measurementRef,
  )!;
  const metric = measurement.metrics.find(
    (item) =>
      item.name === group.name && item.definitionRef === group.definitionRef,
  )!;
  const baseline = comparableBaseline(
    measurement,
    metric,
    measurements,
    candidates,
  );
  const baselineValue = baseline?.values.value ?? null;
  const change =
    baselineValue !== null && baselineValue > 0
      ? ((best.value! - baselineValue) / baselineValue) * 100
      : null;
  return { groups, group, points, best, measurement, baselineValue, change };
}

export function inferenceMetric(
  measurement: MeasurementSummary,
  name: string,
): number | null {
  const metric = measurement.metrics.find((item) => item.name === name);
  return measurement.status === 'succeeded' &&
    metric?.status === 'available' &&
    typeof metric.values.value === 'number'
    ? metric.values.value
    : null;
}

export function compareThroughput(
  baseline?: MeasurementSummary,
  confirmation?: MeasurementSummary,
): { value: number; unit: string; change: number } | null {
  if (
    !baseline?.comparisonKey ||
    baseline.comparisonKey !== confirmation?.comparisonKey ||
    baseline.coverage !== 'complete' ||
    confirmation.coverage !== 'complete'
  )
    return null;
  const metric = confirmation.metrics.find(
    (item) => item.name === 'outputThroughput',
  );
  const baseMetric = baseline.metrics.find(
    (item) => item.name === 'outputThroughput',
  );
  if (
    !metric ||
    !baseMetric ||
    metric.definitionRef !== baseMetric.definitionRef ||
    metric.unit !== baseMetric.unit
  )
    return null;
  const value = inferenceMetric(confirmation, metric.name);
  const base = inferenceMetric(baseline, metric.name);
  if (base === null || base <= 0 || value === null) return null;
  return { value, unit: metric.unit, change: ((value - base) / base) * 100 };
}

/** Interpret the inference report's result paths using experiment-owned references. */
export function inferenceSelection(refs: readonly ResultReference[] = []) {
  const find = (path: string, kind: ResultReference['kind']) =>
    refs.find((ref) => ref.path === path && ref.kind === kind)?.ref;
  return {
    selected: find('/candidateRef', 'candidate'),
    searchBest: find('/searchBestCandidateRef', 'candidate'),
    confirmation: find('/finalMeasurementRef', 'measurement'),
    baselineRef: find('/baselineMeasurementRef', 'measurement'),
  };
}
