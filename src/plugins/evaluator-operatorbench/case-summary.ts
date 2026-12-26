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

import type { JsonObject, JsonValue } from '../../contracts/index.js';
import type { OperatorbenchInput } from '../../contracts/plugin-types/operatorbench.js';
import { object } from '../../shared/json.js';
import type { OperatorCase } from '../shared/operator-task.js';
import type { SdkOperatorResult } from './result.js';

export type CaseRun = {
  selected: OperatorCase;
  result: SdkOperatorResult;
  entries: JsonValue[];
};

function geometricMean(values: (number | null)[]): number {
  let sum = 0;
  for (const value of values) {
    if (value === null || !Number.isFinite(value) || value <= 0)
      throw new Error('Expected a positive finite operator case measurement');
    sum += Math.log(value);
  }
  return Math.exp(sum / values.length);
}

function labels(selected: OperatorCase) {
  return {
    id: selected.id,
    group: selected.group ?? null,
    validationOnly: selected.validationOnly ?? false,
    benchmarkUs: selected.benchmarkUs ?? null,
  };
}

// Keep timing values and run IDs out of the comparison key.
export function caseConditions(
  runs: CaseRun[],
  operation: OperatorbenchInput['action'],
): JsonObject {
  const first = runs[0]!.result.conditions;
  const collect = (key: string): JsonObject => ({
    cases: runs.map(({ result }) => result.conditions?.[key] ?? null),
  });
  return {
    operation,
    format: first?.format ?? null,
    candidateLayout: first?.candidateLayout ?? null,
    ...(operation === 'profile' && {
      assessmentMeasurementRef: first?.assessmentMeasurementRef ?? null,
      assessmentComparisonKey: first?.assessmentComparisonKey ?? null,
    }),
    contract: collect('contract'),
    environment: collect('environment'),
    protocol: collect('protocol'),
    cases: runs.map(({ selected, result }) => ({
      ...labels(selected),
      seed: selected.seed,
      evaluation: result.conditions,
    })),
  };
}

export function caseSummary(
  runs: CaseRun[],
  operation: OperatorbenchInput['action'],
): JsonObject {
  const completed = runs.every(
    ({ result }) =>
      result.status === 'completed' && result.cleanup === 'confirmed',
  );
  const valid = completed && runs.every(({ result }) => result.valid === true);
  const scoring = runs.filter(({ selected }) => !selected.validationOnly);
  const cases = runs.map(({ selected, result }) => ({
    ...labels(selected),
    valid: result.valid,
    candidateMs: result.candidateMs,
    referenceMs: result.referenceMs,
    speedupVsBenchmark:
      operation === 'evaluate' && selected.benchmarkUs && result.candidateMs
        ? selected.benchmarkUs / (1000 * result.candidateMs)
        : null,
    profileStatus: result.profile?.status ?? null,
  }));
  const metrics: JsonObject = {};
  if (operation !== 'profile') {
    metrics.candidateValid = completed ? Number(valid) : null;
    if (operation === 'full-call') {
      metrics.fullCallMeanMs = valid
        ? geometricMean(runs.map((r) => r.result.candidateMs))
        : null;
    } else {
      metrics.latencyMeanMs = valid
        ? geometricMean(scoring.map((r) => r.result.candidateMs))
        : null;
      metrics.referenceMeanMs = valid
        ? geometricMean(scoring.map((r) => r.result.referenceMs))
        : null;
      metrics.speedupVsReference = valid
        ? geometricMean(scoring.map((r) => r.result.speedup))
        : null;
      if (scoring[0]?.selected.benchmarkUs !== undefined)
        metrics.speedupVsBenchmark = valid
          ? geometricMean(
              cases
                .filter((c) => !c.validationOnly)
                .map((c) => c.speedupVsBenchmark),
            )
          : null;
    }
  }
  const profile =
    operation === 'profile'
      ? {
          status:
            completed && cases.every((c) => c.profileStatus === 'completed')
              ? 'completed'
              : 'unavailable',
          metadata: { cases },
          kernels: runs.flatMap(({ selected, result }) => {
            const kernels = result.profile?.kernels;
            return Array.isArray(kernels)
              ? kernels.map((value) => {
                  const kernel = object(value);
                  return {
                    ...kernel,
                    name: [selected.group, selected.id, kernel.name]
                      .filter(Boolean)
                      .join(' / '),
                  };
                })
              : [];
          }),
        }
      : null;
  return { operation, cases, metrics, profile };
}
