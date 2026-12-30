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
  uniqueItems: true,
};
const nonemptyTaskIds = { ...taskIds, minItems: 1 };

export default definePolicy({
  id: 'policy.wikiskill',
  description:
    'Optimize native Agent skills with candidate evaluation and persistent Wiki memory.',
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
          trainTaskIds: nonemptyTaskIds,
          validationTaskIds: nonemptyTaskIds,
          testTaskIds: { ...taskIds, default: [] },
        },
        required: ['trainTaskIds', 'validationTaskIds', 'testTaskIds'],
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
      measurementRef: { type: 'string', minLength: 1 },
      testMeasurementRef: {
        anyOf: [{ type: 'string', minLength: 1 }, { type: 'null' }],
      },
    },
    required: ['candidateRef', 'measurementRef', 'testMeasurementRef'],
    additionalProperties: false,
  },
  require: {
    agent: 'contract.agent',
    proposer: 'contract.proposer',
    evaluator: 'contract.agentbench',
    selector: 'contract.selector-metrics',
  },
  defaults: {
    memory: {
      evidence: {
        excludeSteps: ['baseline', 'baseline_score', 'validate', 'test'],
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
