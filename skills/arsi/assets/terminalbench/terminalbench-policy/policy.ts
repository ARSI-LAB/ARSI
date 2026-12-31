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

export default definePolicy({
  id: 'policy.skill-terminalbench',
  inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  outputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      candidateRef: { type: 'string' },
      measurementRef: { type: 'string' },
      baselineMeasurementRef: { type: 'string' },
    },
    required: ['candidateRef', 'measurementRef', 'baselineMeasurementRef'],
  },
  require: {
    agent: 'contract.agent',
    proposer: 'contract.proposer',
    evaluator: 'contract.agentbench',
    selector: 'contract.selector-metrics',
  },
  configSchema: {
    type: 'object',
    required: ['taskIds', 'goal'],
    properties: {
      goal: { type: 'string', minLength: 1 },
      taskIds: {
        type: 'array',
        minItems: 1,
        uniqueItems: true,
        items: { type: 'string', minLength: 1 },
      },
      maxRounds: { type: 'integer', minimum: 0, maximum: 10, default: 2 },
    },
    additionalProperties: false,
  },
  state: {
    round: 0,
    done: false,
    candidateRef: '',
    measurementRef: '',
    baselineMeasurementRef: '',
  },
  async run(ctx) {
    const { state, config } = ctx;
    const measure = async (candidateRef: string) =>
      ctx.invoke('evaluator', {
        candidateRef,
        taskIds: config.taskIds,
      });
    if (!state.baselineMeasurementRef) {
      const baseline = await measure(ctx.application.initialCandidate);
      state.candidateRef = ctx.application.initialCandidate;
      state.baselineMeasurementRef = state.measurementRef =
        baseline.measurementRef;
      await ctx.checkpoint('baseline');
    }
    while (!state.done && state.round < config.maxRounds) {
      await ctx.session.run('proposal', async () => {
        const edit = await ctx.invoke('proposer', {
          parent: state.candidateRef,
          goal: config.goal,
          evidenceRefs: [state.measurementRef],
          maxCandidates: 1,
        });
        state.round++;
        if (edit.status === 'no-change') {
          state.done = true;
          return;
        }
        if (edit.status !== 'created')
          throw new Error('Expected a single edit');
        const trial = await measure(edit.candidateRef);
        const choice = await ctx.invoke('selector', {
          incumbentMeasurementRef: state.measurementRef,
          candidateMeasurementRef: trial.measurementRef,
        });
        if (choice.accepted) {
          state.candidateRef = edit.candidateRef;
          state.measurementRef = trial.measurementRef;
        }
      });
    }
    const { candidateRef, measurementRef, baselineMeasurementRef } = state;
    return { candidateRef, measurementRef, baselineMeasurementRef };
  },
});
