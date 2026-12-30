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

import { definePolicy } from 'arsi/policy';
import { searchSkills } from './skill-search.js';

const taskIds = {
  type: 'array',
  items: { type: 'string', minLength: 1 },
  minItems: 1,
  uniqueItems: true,
};

export default definePolicy({
  id: 'policy.gym-rsi',
  description:
    'Search on disjoint Gym train_full training and validation tasks. Feasible validation ties advance even when the selector retains the incumbent. Gym compares the final challenger with the original on the locked holdout.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: { candidateRef: { type: 'string', minLength: 1 } },
  },
  configSchema: {
    type: 'object',
    properties: {
      maxRounds: { type: 'integer', minimum: 0, maximum: 100000, default: 3 },
      stopAtScore: { type: ['number', 'null'], default: null },
      dataset: {
        type: 'object',
        properties: {
          trainTaskIds: taskIds,
          validationTaskIds: taskIds,
        },
        required: ['trainTaskIds', 'validationTaskIds'],
        additionalProperties: false,
      },
    },
    required: ['dataset'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      candidateRef: { type: 'string', minLength: 1 },
      searchCandidateRef: { type: 'string', minLength: 1 },
      effectiveRef: { type: 'string', minLength: 1 },
      searchMeasurementRef: { type: 'string', minLength: 1 },
      measurementRef: { type: 'string', minLength: 1 },
      promotionDecision: { enum: ['promote', 'keep-incumbent', 'reject'] },
      promotionReason: { type: 'string', minLength: 1 },
      promotionRef: { type: 'string', minLength: 1 },
    },
    required: [
      'candidateRef',
      'searchCandidateRef',
      'effectiveRef',
      'searchMeasurementRef',
      'measurementRef',
      'promotionDecision',
      'promotionReason',
      'promotionRef',
    ],
    additionalProperties: false,
  },
  require: {
    agent: 'contract.agent',
    proposer: 'contract.proposer',
    evaluator: 'contract.gym',
    selector: 'contract.selector-metrics',
    promotion: 'contract.gym',
  },
  defaults: {
    memory: {
      evidence: {
        excludeSteps: ['baseline', 'baseline_score', 'validate', 'promotion'],
      },
    },
    reflection: { configFile: './reflection.yaml' },
    bindings: {
      agent: {
        plugin: 'agent.pi',
        config: {
          model: '${MODEL_NAME}',
          base_url: '${MODEL_ENDPOINT}',
          api_key: '${MODEL_API_KEY}',
          retries: 3,
          retryBaseDelayMs: 2000,
        },
      },
      proposer: {
        plugin: 'proposer.agent',
        config: {
          agentRef: 'agent',
          prompt: './proposer.md',
          evidenceView: 'training-summary',
        },
      },
      selector: {
        plugin: 'selector.metric',
        config: { metric: 'successRate', direction: 'maximize' },
      },
    },
  },
  run: searchSkills,
});
