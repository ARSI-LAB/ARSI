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
  RunStatistics,
  RepeatedStatistics,
} from '../../../contracts/plugin-types/selector-metrics.js';

type Sample = { ref: string; value: number };

function mean(values: number[]): number {
  return values.reduce((sum, n) => sum + n, 0) / values.length;
}

function summarize(samples: Sample[], sign: number): RunStatistics {
  const sorted = [...samples].sort((a, b) => a.value - b.value);
  const count = sorted.length;
  const min = sorted[0]!,
    max = sorted[count - 1]!;
  const average = mean(samples.map((s) => s.value));
  const variance =
    count < 2
      ? null
      : samples.reduce((sum, s) => sum + (s.value - average) ** 2, 0) /
        (count - 1);
  return {
    count,
    mean: average,
    median:
      (sorted[Math.floor((count - 1) / 2)]!.value +
        sorted[Math.floor(count / 2)]!.value) /
      2,
    min: min.value,
    max: max.value,
    range: max.value - min.value,
    variance,
    standardDeviation: variance === null ? null : Math.sqrt(variance),
    bestMeasurementRef: (sign === 1 ? max : min).ref,
    worstMeasurementRef: (sign === 1 ? min : max).ref,
  };
}

/** Arrays are aligned by the Policy. Positive differences always favor the challenger. */
export function statistics(
  before: Sample[],
  after: Sample[],
  sign: number,
): RepeatedStatistics {
  const incumbent = summarize(before, sign);
  if (!after.length) return { incumbent, candidate: null, paired: null };
  const candidate = summarize(after, sign);
  const pairs = Math.min(before.length, after.length);
  const differences = before
    .slice(0, pairs)
    .map((a, i) => sign * (after[i]!.value - a.value));
  const wins = differences.filter((d) => d > 0).length,
    losses = differences.filter((d) => d < 0).length;
  const meanDifference = mean(differences);
  const control = mean(before.slice(0, pairs).map((s) => s.value));
  return {
    incumbent,
    candidate,
    paired: {
      pairs,
      wins,
      losses,
      ties: pairs - wins - losses,
      unpairedIncumbent: before.length - pairs,
      unpairedCandidate: after.length - pairs,
      differences,
      meanDifference,
      relativeImprovement: control > 0 ? meanDifference / control : null,
    },
  };
}
