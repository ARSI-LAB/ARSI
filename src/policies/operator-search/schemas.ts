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

const nonEmptyString = { type: 'string', minLength: 1 };

const nullableRef = { anyOf: [nonEmptyString, { type: 'null' }] };

const decisionFields = {
  decisionRef: nullableRef,
  summaryRef: nonEmptyString,
  historyRef: nonEmptyString,
  outcome: {
    enum: [
      'adopted',
      'verified-no-gain',
      'verification-failed',
      'no-change',
      'proposal-failed',
    ],
  },
  accepted: { type: 'boolean' },
  repairCount: { type: 'integer', minimum: 0 },
};

export const configSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    goal: nonEmptyString,
    caseIds: {
      type: 'array',
      minItems: 1,
      uniqueItems: true,
      items: nonEmptyString,
    },
    maxAttempts: { type: 'integer', minimum: 1, default: 3 },
    repairLimit: { type: 'integer', minimum: 0, default: 3 },
    metricsEnabled: { type: 'boolean', default: false },
    maxRounds: { type: 'integer', minimum: 1, default: 10 },
    fixedMetricsRounds: { type: 'boolean', default: false },
    maxNoImprovement: { type: 'integer', minimum: 1, default: 5 },
    maxConsecutiveNoChange: { type: 'integer', minimum: 1, default: 3 },
  },
  required: ['goal', 'caseIds'],
};

export const outputSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    bestCandidateRef: nonEmptyString,
    bestMeasurementRef: nonEmptyString,
    finalMeasurementRef: nonEmptyString,
    finalDecisionRef: nonEmptyString,
    finalValidity: { enum: ['valid', 'invalid'] },
    finalTimingStable: { type: ['boolean', 'null'] },
    delivery: {
      type: ['object', 'null'],
      additionalProperties: false,
      required: [
        'rankedCandidateRef',
        'rankedMeasurementRef',
        'baselineCandidateRef',
        'baselineMeasurementRef',
        'candidateMeasurementRef',
        'accepted',
      ],
      properties: {
        rankedCandidateRef: nonEmptyString,
        rankedMeasurementRef: nonEmptyString,
        baselineCandidateRef: nonEmptyString,
        baselineMeasurementRef: nonEmptyString,
        candidateMeasurementRef: nonEmptyString,
        accepted: { type: 'boolean' },
      },
    },
    analysisRef: nullableRef,
    historyRef: nullableRef,
    attempts: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          attempt: { type: 'integer', minimum: 1 },
          candidateRefs: {
            type: 'array',
            minItems: 1,
            uniqueItems: true,
            items: nonEmptyString,
          },
          measurementRefs: {
            type: 'array',
            uniqueItems: true,
            items: nonEmptyString,
          },
          ...decisionFields,
        },
        required: [
          'attempt',
          'candidateRefs',
          'measurementRefs',
          'decisionRef',
          'summaryRef',
          'historyRef',
          'outcome',
          'accepted',
          'repairCount',
        ],
      },
    },
    stopReason: {
      enum: [
        'max-attempts',
        'accepted',
        'no-static-issues',
        'diagnosis-unavailable',
        'max-rounds',
        'no-improvement',
        'no-new-hypothesis',
        'consecutive-no-change',
        'profiling-unavailable',
      ],
    },
    staticHistoryRef: nullableRef,
    metricsRounds: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          round: { type: 'integer', minimum: 1 },
          parentCandidateRef: nonEmptyString,
          candidateRefs: { type: 'array', minItems: 1, items: nonEmptyString },
          measurementRefs: { type: 'array', items: nonEmptyString },
          ...decisionFields,
          diagnosticMeasurementRef: nullableRef,
          candidateDiagnosticMeasurementRef: nullableRef,
        },
        required: [
          'round',
          'parentCandidateRef',
          'candidateRefs',
          'measurementRefs',
          'decisionRef',
          'summaryRef',
          'historyRef',
          'diagnosticMeasurementRef',
          'candidateDiagnosticMeasurementRef',
          'outcome',
          'accepted',
          'repairCount',
        ],
      },
    },
    diagnosticRefs: { type: 'array', items: nonEmptyString },
    noImprovementCount: { type: 'integer', minimum: 0 },
    consecutiveNoChangeCount: { type: 'integer', minimum: 0 },
    phase: { enum: ['static', 'metrics'] },
  },
  required: [
    'bestCandidateRef',
    'bestMeasurementRef',
    'finalMeasurementRef',
    'finalDecisionRef',
    'finalValidity',
    'finalTimingStable',
    'analysisRef',
    'historyRef',
    'attempts',
    'stopReason',
    'staticHistoryRef',
    'metricsRounds',
    'diagnosticRefs',
    'noImprovementCount',
    'consecutiveNoChangeCount',
    'phase',
  ],
};
