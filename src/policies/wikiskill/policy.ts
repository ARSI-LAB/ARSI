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
import { candidateInputSchema, call, list, record } from '../shared.js';
import {
  searchSkills,
  skillConfigSchema,
  skillDefaults,
} from '../skill-search.js';

export default definePolicy({
  id: 'policy.wikiskill',
  description:
    'Optimize native Agent skills with candidate evaluation and persistent Wiki memory.',
  inputSchema: candidateInputSchema,
  configSchema: skillConfigSchema('wiki'),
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
  defaults: skillDefaults('./proposer.md', 'test'),
  async run(ctx) {
    const { state } = ctx;
    await searchSkills(ctx, 'wiki');
    const taskIds = list(record(ctx.config.dataset).testTaskIds);
    if (taskIds.length && !state.testMeasurement) {
      const test = await call(ctx, 'test', 'evaluator', {
        candidateRef: state.incumbent,
        taskIds,
      });
      state.testMeasurement = test.measurementRef;
      await ctx.checkpoint('test');
    }
    return {
      candidateRef: state.incumbent,
      measurementRef: state.measurement,
      testMeasurementRef: state.testMeasurement ?? null,
    };
  },
});
