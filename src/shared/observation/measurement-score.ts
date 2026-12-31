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
  MeasurementSummary,
  MetricObservation,
} from '../../contracts/observation.js';

const primaryNames = [
  'score',
  'meanReward',
  'reward.reward',
  'reward.overall',
  'reward.test_pass_rate',
  'outputThroughput',
];

export function primaryMetric(
  metrics: readonly MetricObservation[],
): MetricObservation | undefined {
  const available = metrics.filter(
    (metric) =>
      metric.status === 'available' &&
      Object.values(metric.values).some((value) => Number.isFinite(value)),
  );
  return (
    primaryNames
      .map((name) => available.find((metric) => metric.name === name))
      .find((metric) => metric !== undefined) ??
    available[0] ??
    metrics[0]
  );
}

export function deliveryScores(
  measurements: readonly MeasurementSummary[],
  refs: readonly string[],
): { scores: MeasurementSummary[]; metric: MetricObservation | undefined } {
  const byRef = new Map(measurements.map((item) => [item.ref, item]));
  const scores = refs.flatMap((ref) => byRef.get(ref) ?? []);
  return {
    scores,
    metric: primaryMetric(scores.flatMap((item) => item.metrics)),
  };
}

export function metricLabel(
  metric: Pick<MetricObservation, 'name' | 'unit'>,
): string {
  const names: Record<string, string> = {
    meanReward: 'Average score',
    score: 'Score',
    'reward.reward': 'Score',
    'reward.overall': 'Score',
    'reward.test_pass_rate': 'Pass rate',
    outputThroughput: 'Output throughput',
    inputThroughput: 'Input throughput',
    requestThroughput: 'Request throughput',
    totalThroughput: 'Total throughput',
    tpotP90: 'TPOT P90',
    ttftP90: 'TTFT P90',
    requestLatencyP90: 'Request latency P90',
  };
  const label = names[metric.name] ?? metric.name;
  return primaryNames.includes(metric.name) &&
    metric.name !== 'outputThroughput'
    ? label
    : `${label} (${metric.unit})`;
}

export function primaryScore(
  measurement: MeasurementSummary,
  metric = primaryMetric(measurement.metrics),
): number | null {
  return metric && primaryNames.includes(metric.name)
    ? metricValue(measurement, metric)
    : null;
}

export function metricValue(
  measurement: MeasurementSummary,
  selected: Pick<MetricObservation, 'name' | 'unit'>,
): number | null {
  const metric = measurement.metrics.find(
    (item) => item.name === selected.name && item.unit === selected.unit,
  );
  return measurement.status === 'succeeded' &&
    metric?.status === 'available' &&
    typeof metric.values.value === 'number' &&
    Number.isFinite(metric.values.value)
    ? metric.values.value
    : null;
}

/** Average each recorded session first so repeated evaluations do not overweight a task. */
export function sessionAverage(
  groups: readonly (readonly MeasurementSummary[])[],
  metric = primaryMetric(groups.flat().flatMap((item) => item.metrics)),
): number | null {
  const means = groups.flatMap((group) => {
    const values = group
      .map((item) => primaryScore(item, metric))
      .filter((value): value is number => value !== null);
    return values.length
      ? [values.reduce((sum, value) => sum + value, 0) / values.length]
      : [];
  });
  return means.length
    ? means.reduce((sum, value) => sum + value, 0) / means.length
    : null;
}
