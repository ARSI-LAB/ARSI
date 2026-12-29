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

import type { RecipeDeclaration } from '../../../contracts/recipe.js';
import type { Delivery } from '../../../contracts/dashboard.js';
import type {
  MeasurementSummary,
  ResultReference,
} from '../../../contracts/observation.js';
import type { JsonValue } from '../../../contracts/json.js';

/** Interpret each returned delivery separately. Never elect a winner by score or recency. */
export function finalResults(
  references: readonly ResultReference[],
  measurements: readonly MeasurementSummary[],
  output?: JsonValue,
  declared?: RecipeDeclaration['delivery'],
): Delivery {
  const fields =
    output && typeof output === 'object' && !Array.isArray(output)
      ? output
      : {};
  const refs = new Map(references.map((item) => [item.path, item]));
  function at(path: string, kind: ResultReference['kind']) {
    const item = refs.get(path);
    return item?.kind === kind ? item.ref : undefined;
  }
  const delivery: Delivery = {
    candidates: [],
    measurementRefs: [],
    missingMeasurements: [],
  };
  const baseline = at(
    declared?.baselineMeasurementRef ?? '/baselineMeasurementRef',
    'measurement',
  );
  const search = at('/searchBestCandidateRef', 'candidate');
  const retest = at('/finalMeasurementRef', 'measurement');
  const confirmation = declared?.baselineMeasurementRef
    ? at(declared.measurementRef, 'measurement')
    : retest;
  if (baseline) delivery.baselineRef = baseline;
  if (search) delivery.searchBest = search;
  if (confirmation) delivery.confirmation = confirmation;
  if (typeof fields.finalFeasible === 'boolean')
    delivery.finalFeasible = fields.finalFeasible;
  if (
    !declared &&
    (fields.status === 'no-feasible-configuration' ||
      fields.candidateFeasible === false)
  ) {
    delivery.noFeasible = true;
    return delivery;
  }
  const owned = new Map(measurements.map((m) => [m.ref, m]));
  const candidates = new Set<string>(),
    scores = new Set<string>(),
    missing = new Set<string>();
  function pair(
    candidate: string | undefined,
    paths: string[],
    declaredCandidate?: JsonValue,
  ) {
    // An explicit candidate outside this experiment cannot be replaced by a different one from a score.
    if (!candidate && typeof declaredCandidate === 'string') {
      delivery.conflict = true;
      return;
    }
    if (candidate) candidates.add(candidate);
    for (const path of paths) {
      const ref = at(path, 'measurement');
      if (!ref) continue;
      const measurement = owned.get(ref);
      if (!measurement) {
        missing.add(ref);
        continue;
      }
      if (candidate && measurement.candidateRef !== candidate) {
        delivery.conflict = true;
        continue;
      }
      if (
        !declared &&
        path === '/finalMeasurementRef' &&
        delivery.finalFeasible === false
      )
        continue;
      candidates.add(measurement.candidateRef);
      scores.add(ref);
    }
  }
  const best = at('/bestCandidateRef', 'candidate');
  const explicit = at('/candidateRef', 'candidate');
  if (declared) {
    const candidate = at(declared.candidateRef, 'candidate');
    if (candidate) pair(candidate, [declared.measurementRef]);
    else if (output !== undefined) delivery.conflict = true;
  } else if (
    best ||
    typeof fields.bestCandidateRef === 'string' ||
    at('/bestMeasurementRef', 'measurement')
  ) {
    pair(best, ['/bestMeasurementRef'], fields.bestCandidateRef);
  } else if (
    explicit ||
    typeof fields.candidateRef === 'string' ||
    at('/measurementRef', 'measurement') ||
    at('/testMeasurementRef', 'measurement') ||
    confirmation
  ) {
    pair(
      explicit,
      ['/measurementRef', '/testMeasurementRef', '/finalMeasurementRef'],
      fields.candidateRef,
    );
  } else {
    const tasks = new Set<string>();
    for (const { path } of references) {
      const match =
        /^(\/deliveries\/\d+)\/(?:candidateRef|measurementRef)$/.exec(path);
      if (match) tasks.add(match[1]!);
    }
    for (const task of tasks) {
      const row = Array.isArray(fields.deliveries)
        ? fields.deliveries[Number(task.split('/')[2])]
        : undefined;
      pair(
        at(task + '/candidateRef', 'candidate'),
        [task + '/measurementRef'],
        row && typeof row === 'object' && !Array.isArray(row)
          ? row.candidateRef
          : undefined,
      );
    }
    if (!tasks.size) pair(at('/result', 'candidate'), ['/result']);
  }
  if (retest && !scores.has(retest)) delivery.retestRef = retest;
  delivery.candidates = [...candidates];
  delivery.measurementRefs = [...scores];
  delivery.missingMeasurements = [...missing];
  return delivery;
}
