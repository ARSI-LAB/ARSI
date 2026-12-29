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

import type { Delivery } from '../../../contracts/dashboard.js';
import type { MeasurementSummary } from '../../../contracts/observation.js';
import {
  scoreGroups,
  scorePoints,
  type ScoreGroup,
  type ScorePoint,
} from '../../../shared/observation/metric-data.js';
import {
  deliveryScores,
  primaryMetric,
} from '../../../shared/observation/measurement-score.js';

export function candidateScores(
  measurements: MeasurementSummary[],
  stage: (ref: string) => string,
  delivery: Delivery,
): { group: ScoreGroup | undefined; scores: Map<string, ScorePoint> } {
  const { scores: delivered, metric } = deliveryScores(
    measurements,
    delivery.measurementRefs,
  );
  // Use the first returned evaluation per candidate when both validation and test results exist.
  const selected = new Map<string, string>();
  for (const row of delivered) {
    if (!selected.has(row.candidateRef))
      selected.set(row.candidateRef, row.ref);
  }
  const anchor =
    metric &&
    delivered.find((row) =>
      row.metrics.some(
        (item) => item.name === metric.name && item.unit === metric.unit,
      ),
    );
  const groupForDelivery =
    anchor &&
    scoreGroups([anchor]).find(
      (group) => group.name === metric.name && group.unit === metric.unit,
    );

  // Inference compares workloads across stages. Other evaluations stay in the same stage.
  const preferred =
    metric ?? primaryMetric(measurements.flatMap((item) => item.metrics));
  const target = anchor ? stage(anchor.ref) : 'Validation set';
  const matching =
    preferred?.name === 'outputThroughput'
      ? measurements
      : measurements.filter((row) => stage(row.ref) === target);
  const records = matching.length ? matching : measurements;
  const group = groupForDelivery ?? defaultGroup(records, measurements);
  const statistic = group?.statistics.includes('value')
    ? 'value'
    : (group?.statistics[0] ?? 'value');
  const scores = new Map<string, ScorePoint>();
  const final = new Set(delivery.candidates);
  if (group) {
    for (const point of scorePoints(records, group, statistic, measurements)) {
      // A missing or unverified delivery must never inherit another evaluation's score.
      if (
        final.has(point.candidateRef) &&
        selected.get(point.candidateRef) !== point.measurementRef
      )
        continue;
      scores.set(point.candidateRef, point);
    }
  }
  return { group, scores };
}

function defaultGroup(
  records: MeasurementSummary[],
  measurements: MeasurementSummary[],
): ScoreGroup | undefined {
  const name = primaryMetric(records.flatMap((item) => item.metrics))?.name;
  const groups = scoreGroups(records).filter((item) => item.name === name);
  return (
    groups.find(
      (item) =>
        item.comparable &&
        scorePoints(records, item, 'value', measurements).some(
          (point) => point.value !== null,
        ),
    ) ?? groups[0]
  );
}
