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

import type { MeasurementSummary } from '../../../contracts/observation.js';
import {
  scoreGroups,
  scorePoints,
  type ScoreGroup,
  type ScorePoint,
} from '../../../shared/observation/metric-data.js';
import { primaryMetric } from '../../../shared/observation/measurement-score.js';

/** Inference evaluations share a workload rather than training/validation stage labels. */
export function candidateScores(
  measurements: MeasurementSummary[],
  validationRefs: ReadonlySet<string>,
): { group: ScoreGroup | undefined; scores: Map<string, ScorePoint> } {
  const preferred = primaryMetric(measurements.flatMap((item) => item.metrics));
  const validation = measurements.filter((item) =>
    validationRefs.has(item.ref),
  );
  const records =
    preferred?.name === 'outputThroughput' || !validation.length
      ? measurements
      : validation;
  const name = primaryMetric(records.flatMap((item) => item.metrics))?.name;
  const groups = scoreGroups(records).filter((item) => item.name === name);
  const group =
    groups.find(
      (item) =>
        item.comparable &&
        scorePoints(records, item, 'value', measurements).some(
          (point) => point.value !== null,
        ),
    ) ?? groups[0];
  const statistic = group?.statistics.includes('value')
    ? 'value'
    : (group?.statistics[0] ?? 'value');
  return {
    group,
    scores: new Map(
      group
        ? scorePoints(records, group, statistic, measurements).map((point) => [
            point.candidateRef,
            point,
          ])
        : [],
    ),
  };
}
