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
  ResultReference,
} from '../../api/observation-client.js';

/** Use only returned references; scores and ordering never select a winner; explicit deliveries take precedence over history. */
export function finalResults(
  references: readonly ResultReference[],
  measurements: readonly MeasurementSummary[],
): {
  candidates: string[];
  scores: { measurement: MeasurementSummary; paths: string[] }[];
  missingMeasurements: string[];
  retestRef?: string;
} {
  // Built-in Policies return deliveries at these explicit top-level paths.
  // Their baseline and search-history references are evidence, not deliveries.
  const bestCandidate = references.find(
    (ref) => ref.path === '/bestCandidateRef' && ref.kind === 'candidate',
  );
  const bestMeasurement = references.find(
    (ref) => ref.path === '/bestMeasurementRef' && ref.kind === 'measurement',
  );
  if (bestCandidate && bestMeasurement) {
    const selected = measurements.find(
      (item) => item.ref === bestMeasurement.ref,
    );
    const retest = references.find(
      (ref) =>
        ref.path === '/finalMeasurementRef' && ref.kind === 'measurement',
    );
    return {
      candidates: [bestCandidate.ref],
      scores: selected
        ? [{ measurement: selected, paths: [bestMeasurement.path] }]
        : [],
      missingMeasurements: selected ? [] : [bestMeasurement.ref],
      ...(retest &&
        retest.ref !== bestMeasurement.ref && { retestRef: retest.ref }),
    };
  }
  const deliveryPaths = new Set([
    '/candidateRef',
    '/measurementRef',
    '/testMeasurementRef',
    '/bestCandidateRef',
    '/bestMeasurementRef',
    '/finalMeasurementRef',
  ]);
  const explicit = references.filter((reference) =>
    deliveryPaths.has(reference.path),
  );
  const deliveries = explicit.length ? explicit : references;
  const returned = new Map<string, string[]>();
  for (const reference of deliveries) {
    if (reference.kind !== 'measurement') continue;
    const paths = returned.get(reference.ref) ?? [];
    paths.push(reference.path);
    returned.set(reference.ref, paths);
  }
  const owned = new Map(
    measurements.map((measurement) => [measurement.ref, measurement]),
  );
  const scores: { measurement: MeasurementSummary; paths: string[] }[] = [];
  const missingMeasurements: string[] = [];
  for (const [ref, paths] of returned) {
    const measurement = owned.get(ref);
    if (measurement) scores.push({ measurement, paths });
    else missingMeasurements.push(ref);
  }
  // A returned measurement identifies its candidate, including nested task deliveries.
  // Other output references may describe baselines rather than delivered versions.
  const candidates = [
    ...new Set(
      returned.size
        ? scores.map(({ measurement }) => measurement.candidateRef)
        : deliveries
            .filter((reference) => reference.kind === 'candidate')
            .map((reference) => reference.ref),
    ),
  ];
  return { candidates, scores, missingMeasurements };
}
