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
  id: 'policy.prompt-check',
  require: {
    proposer: 'contract.proposer',
    evaluator: 'contract.agentbench',
    selector: 'contract.selector-metrics',
  },
  configSchema: {
    type: 'object',
    properties: {
      maxRounds: { type: 'integer', minimum: 0, maximum: 2, default: 2 },
    },
    additionalProperties: false,
  },
  async run(ctx) {
    const measure = async (candidateRef: string) => {
      const { measurementRef } = await ctx.invoke('evaluator', {
        candidateRef,
        taskIds: ['prompt-check'],
      });
      return { candidateRef, measurementRef };
    };
    const baseline = await measure(ctx.application.initialCandidate);
    let best = baseline;
    for (let round = 0; round < ctx.config.maxRounds; round++) {
      const edit = await ctx.invoke('proposer', {
        parent: best.candidateRef,
        goal: 'Include the instruction Check the answer in the prompt.',
        evidenceRefs: [best.measurementRef],
        maxCandidates: 1,
      });
      if (edit.status === 'no-change') break;
      if (edit.status !== 'created') throw new Error('Expected one edit');
      const trial = await measure(edit.candidateRef);
      const decision = await ctx.invoke('selector', {
        incumbentMeasurementRef: best.measurementRef,
        candidateMeasurementRef: trial.measurementRef,
      });
      if (decision.accepted) best = trial;
    }
    return { baselineMeasurementRef: baseline.measurementRef, ...best };
  },
});
