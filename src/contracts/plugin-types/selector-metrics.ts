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

export type MetricSelectorInput = {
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
};

export const metricSelectorContract = defineContract({
  id: 'contract.selector-metrics',
  input_schema: {
    additionalProperties: false,
    properties: {
      candidateMeasurementRef: {
        minLength: 1,
        type: 'string',
      },
      incumbentMeasurementRef: {
        minLength: 1,
        type: 'string',
      },
    },
    required: ['incumbentMeasurementRef', 'candidateMeasurementRef'],
    type: 'object',
  },
  output_schema: {
    additionalProperties: false,
    properties: {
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
