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

import type { MeasurementSummary } from '../../api/observation-client.js';

/** A display abbreviation of the real ID, never a generation or ordering label. */
export function candidateLabel(ref: string): string {
  const marker = ref.lastIndexOf('candidate-');
  const token = marker < 0 ? ref : ref.slice(marker + 'candidate-'.length);
  return `C-${token.length <= 10 ? token : `${token.slice(0, 6)}…${token.slice(-4)}`}`;
}
/** Number the complete experiment's recorded evaluations before any view filtering. */
export function evaluationOrdinals(
  measurements: readonly MeasurementSummary[],
): Map<string, number> {
  const result = new Map<string, number>();
  for (const measurement of [...measurements].sort(
    (a, b) =>
      (a.startedAt ?? '').localeCompare(b.startedAt ?? '') ||
      a.ref.localeCompare(b.ref),
  ))
    if (!result.has(measurement.ref))
      result.set(measurement.ref, result.size + 1);
  return result;
}
// Display precision only; recorded values remain unchanged.
export function scoreLabel(value: number): string {
  return (Math.abs(value) < 0.005 ? 0 : value).toLocaleString(undefined, {
    notation: 'standard',
    maximumFractionDigits: 2,
  });
}
