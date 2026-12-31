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

const taskIds = {
  type: 'array',
  minItems: 1,
  uniqueItems: true,
  items: { type: 'string', minLength: 1 },
};

export const configSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['dataset'],
  properties: {
    dataset: {
      type: 'object',
      additionalProperties: false,
      required: ['trainTaskIds', 'validationTaskIds'],
      properties: { trainTaskIds: taskIds, validationTaskIds: taskIds },
    },
  },
};

export const outputSchema = {
  type: 'object',
  additionalProperties: false,
  required: [
    'baselineCandidateRef',
    'bestCandidateRef',
    'bestAggregateScore',
    'completedRounds',
    'rolloutsUsed',
    'maxRollouts',
    'feedbackTaskIds',
    'selectionTaskIds',
    'datasetDegenerate',
    'candidates',
    'rounds',
    'weightsChanged',
  ],
  properties: {
    baselineCandidateRef: { type: ['string', 'null'] },
    bestCandidateRef: { type: ['string', 'null'] },
    bestAggregateScore: { type: ['number', 'null'] },
    completedRounds: { type: 'integer', minimum: 0 },
    rolloutsUsed: { type: 'integer', minimum: 0 },
    maxRollouts: { type: 'integer', minimum: 0 },
    feedbackTaskIds: { type: 'array', items: { type: 'string' } },
    selectionTaskIds: { type: 'array', items: { type: 'string' } },
    datasetDegenerate: { type: 'boolean' },
    stopReason: { type: ['string', 'null'] },
    candidates: { type: 'array', items: { type: 'object' } },
    rounds: { type: 'array', items: { type: 'object' } },
    weightsChanged: { const: false },
  },
};
