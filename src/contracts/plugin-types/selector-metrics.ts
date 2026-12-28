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

import { defineContract } from '../contract.js';
import { recordSchema } from '../models/measurement.js';

/** Each list is a single candidate in pair order. Omit the challenger for a profile. */
export type RepeatedInput = {
  incumbentMeasurementRefs: string[];
  candidateMeasurementRefs?: string[];
  itemMetric?: string;
};
export type RunStatistics = {
  count: number;
  mean: number;
  median: number;
  min: number;
  max: number;
  range: number;
  variance: number | null;
  standardDeviation: number | null;
  bestMeasurementRef: string;
  worstMeasurementRef: string;
};
export type RepeatedStatistics = {
  incumbent: RunStatistics;
  candidate: RunStatistics | null;
  paired: {
    pairs: number;
    wins: number;
    losses: number;
    ties: number;
    unpairedIncumbent: number;
    unpairedCandidate: number;
    differences: number[];
    meanDifference: number;
    relativeImprovement: number | null;
  } | null;
};
export type ItemStatistics = {
  incumbent: RunStatistics;
  candidate: RunStatistics | null;
  paired: RepeatedStatistics['paired'];
  itemId: string;
  varianceShare: number | null;
  leaveOneOutDifference: number | null;
};

const ref = { type: 'string', minLength: 1 };
const refs = { type: 'array', minItems: 1, uniqueItems: true, items: ref };
const value = { type: 'number' };
const optionalNumber = { type: ['number', 'null'] };
const count = { type: 'integer', minimum: 0 };
const stats = recordSchema({
  count,
  mean: value,
  median: value,
  min: value,
  max: value,
  range: value,
  variance: optionalNumber,
  standardDeviation: optionalNumber,
  bestMeasurementRef: ref,
  worstMeasurementRef: ref,
});
const groupFields = {
  incumbent: stats,
  candidate: { anyOf: [stats, { type: 'null' }] },
  paired: {
    anyOf: [
      { type: 'null' },
      recordSchema({
        pairs: count,
        wins: count,
        losses: count,
        ties: count,
        unpairedIncumbent: count,
        unpairedCandidate: count,
        differences: { type: 'array', items: value },
        meanDifference: value,
        relativeImprovement: optionalNumber,
      }),
    ],
  },
};

export type MetricSelectorInput =
  | RepeatedInput
  | {
      incumbentMeasurementRef: string;
      candidateMeasurementRef: string;
    };
export type MetricSelectorOutput = {
  accepted: boolean;
  candidateFeasible: boolean;
  selectedCandidateRef: string;
  reason: string;
  decisionRef: string;
  measurementRef: string;
  metric: string;
  incumbentValue: number;
  candidateValue: number | null;
  selectedValue: number;
  /** In grouped decisions measurementRef anchors this list. The mean belongs to the group. */
  selectedMeasurementRefs?: string[];
  statistics?: RepeatedStatistics;
  items?: ItemStatistics[];
};

export const metricSelectorContract = defineContract({
  id: 'contract.selector-metrics',
  input_schema: {
    type: 'object',
    properties: {
      incumbentMeasurementRef: ref,
      candidateMeasurementRef: ref,
      incumbentMeasurementRefs: refs,
      candidateMeasurementRefs: refs,
      itemMetric: ref,
    },
    oneOf: [
      recordSchema({
        incumbentMeasurementRef: ref,
        candidateMeasurementRef: ref,
      }),
      recordSchema(
        {
          incumbentMeasurementRefs: refs,
          candidateMeasurementRefs: refs,
          itemMetric: ref,
        },
        ['incumbentMeasurementRefs'],
      ),
    ],
  },
  output_schema: {
    additionalProperties: false,
    properties: {
      selectedMeasurementRefs: refs,
      statistics: recordSchema(groupFields),
      items: {
        type: 'array',
        items: recordSchema({
          ...groupFields,
          itemId: ref,
          varianceShare: optionalNumber,
          leaveOneOutDifference: optionalNumber,
        }),
      },
      accepted: {
        type: 'boolean',
      },
      candidateFeasible: {
        type: 'boolean',
      },
      candidateValue: {
        type: ['number', 'null'],
      },
      decisionRef: {
        minLength: 1,
        type: 'string',
      },
      incumbentValue: {
        type: 'number',
      },
      measurementRef: {
        minLength: 1,
        type: 'string',
      },
      metric: {
        minLength: 1,
        type: 'string',
      },
      reason: {
        type: 'string',
      },
      selectedCandidateRef: {
        minLength: 1,
        type: 'string',
      },
      selectedValue: {
        type: 'number',
      },
    },
    required: [
      'accepted',
      'candidateFeasible',
      'selectedCandidateRef',
      'reason',
      'decisionRef',
      'measurementRef',
      'metric',
      'incumbentValue',
      'candidateValue',
      'selectedValue',
    ],
    type: 'object',
  },
});
