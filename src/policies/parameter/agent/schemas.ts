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

export const configSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    parameterFile: { type: 'string', minLength: 1, default: 'tuning.json' },
    maxTrials: {
      type: 'integer',
      minimum: 1,
      default: 8,
      description:
        'Maximum candidate attempts and proposal rounds; empty proposals consume a round.',
    },
    candidatesPerRound: { type: 'integer', minimum: 1, maximum: 6, default: 4 },
    goal: {
      type: 'string',
      minLength: 1,
      default:
        'Propose ranked configuration candidates that improve the configured objective while preserving the target requirements and selection constraints.',
    },
    selection: { type: 'object', default: {} },
  },
};

export const outputSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: { enum: ['selected', 'no-feasible-configuration'] },
    stopReason: { enum: ['max-trials', 'max-proposal-rounds', null] },
    baselineCandidateRef: { type: 'string', minLength: 1 },
    baselineMeasurementRef: { type: 'string', minLength: 1 },
    candidateRef: { type: 'string', minLength: 1 },
    measurementRef: { type: 'string', minLength: 1 },
    candidateFeasible: { type: 'boolean' },
    trials: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          candidateRef: { type: 'string' },
          measurementRef: { type: 'string', minLength: 1 },
          status: { const: 'measured' },
          reason: { type: 'string' },
          accepted: { type: 'boolean' },
          candidateFeasible: { type: 'boolean' },
        },
        required: [
          'candidateRef',
          'measurementRef',
          'status',
          'reason',
          'accepted',
          'candidateFeasible',
        ],
      },
    },
  },
  required: [
    'status',
    'stopReason',
    'baselineCandidateRef',
    'baselineMeasurementRef',
    'candidateRef',
    'measurementRef',
    'candidateFeasible',
    'trials',
  ],
};
