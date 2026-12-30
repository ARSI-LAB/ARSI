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
  id: 'policy.greedy',
  description:
    'Keep a proposal only when it improves the incumbent on the same tasks.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: { candidateRef: { type: 'string', minLength: 1 } },
  },
  configSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      goal: { type: 'string', minLength: 1 },
      maxRounds: { type: 'integer', minimum: 1 },
      unitIds: {
        type: 'array',
        uniqueItems: true,
        items: { type: 'string', minLength: 1 },
      },
    },
    required: ['goal', 'maxRounds', 'unitIds'],
  },
  outputSchema: {
    type: 'object',
    properties: {
      candidateRef: { type: 'string', minLength: 1 },
      measurementRef: { type: 'string', minLength: 1 },
      lastCandidateRef: { type: ['string', 'null'] },
    },
    required: ['candidateRef', 'measurementRef', 'lastCandidateRef'],
    additionalProperties: false,
  },
  require: {
    agent: 'contract.agent',
    proposer: 'contract.proposer',
    evaluator: 'contract.agentbench',
    selector: 'contract.selector-metrics',
  },
  defaults: {
    bindings: {
      agent: { plugin: 'agent.codex' },
      proposer: {
        plugin: 'proposer.agent',
        config: {
          agentRef: 'agent',
          delivery: 'files',
          prompt: './files.md',
          evidenceView: 'training-summary',
        },
      },
      selector: {
        plugin: 'selector.metric',
        config: { metric: 'successRate', direction: 'maximize' },
      },
    },
  },
  async run(ctx) {
    const { state, config } = ctx;
    const taskIds = config.unitIds;
    const limit = Number(config.maxRounds);
    if (!state.measurement) {
      const initial =
        ctx.input.candidateRef ?? ctx.application.initialCandidate;
      if (typeof initial !== 'string' || !initial)
        throw new Error('Expected an initial candidate reference');
      state.incumbent = initial;
      const baseline = await ctx.invoke(
        'evaluator',
        {
          candidateRef: state.incumbent,
          taskIds,
        },
        { step: 'baseline' },
      );
      state.measurement = baseline.measurementRef;
      state.round = 0;
      state.lastCandidate = null;
      await ctx.checkpoint('baseline');
    }

    while (Number(state.round) < limit) {
      await ctx.session.run('search', async () => {
        const proposal = await ctx.invoke(
          'proposer',
          {
            parent: state.incumbent,
            goal: config.goal,
            evidenceRefs: [state.measurement],
          },
          { step: 'propose' },
        );
        if (proposal.status !== 'no-change') {
          const result = await ctx.invoke(
            'evaluator',
            {
              candidateRef: proposal.candidateRef,
              taskIds,
            },
            { step: 'measure' },
          );
          const choice = await ctx.invoke(
            'selector',
            {
              incumbentMeasurementRef: state.measurement,
              candidateMeasurementRef: result.measurementRef,
            },
            { step: 'select' },
          );
          state.lastCandidate = proposal.candidateRef;
          state.incumbent = choice.selectedCandidateRef;
          state.measurement = choice.measurementRef;
        }
        state.round = Number(state.round) + 1;
        ctx.reportProgress({
          name: 'rounds',
          current: state.round,
          total: limit,
        });
      });
    }
    return {
      candidateRef: state.incumbent,
      measurementRef: state.measurement,
      lastCandidateRef: state.lastCandidate,
    };
  },
});
