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

import { jsonArray, jsonObject, definePolicy } from 'arsi/policy';
import {
  searchDefaults,
  searchResultSchema,
  baseline,
  result,
  trial,
} from '../search.js';

export default definePolicy({
  id: 'policy.parameter-optuna',
  description:
    'Optimize parameters with Optuna proposals and metric-based candidate selection.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: { candidateRef: { type: 'string', minLength: 1 } },
  },
  configSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      maxTrials: { type: 'integer', minimum: 1, maximum: 1000, default: 50 },
    },
  },
  outputSchema: searchResultSchema(
    ['search-exhausted', 'sampling-limit', 'max-trials'],
    { searchStateRef: { type: ['string', 'null'] } },
  ),
  require: {
    proposer: 'contract.proposer-iterative',
    evaluator: 'contract.inferencebench',
    selector: 'contract.selector-metrics',
  },
  defaults: searchDefaults('proposer.optuna'),
  async run(ctx) {
    const { state } = ctx;
    const parent = await baseline(ctx);
    if (!state.searchStateRef) {
      const initialized = await ctx.invoke(
        'proposer',
        {
          action: 'initialize',
          parent,
        },
        { step: 'initialize' },
      );
      state.searchStateRef = initialized.stateRef;
      await ctx.checkpoint('initialized');
    }
    const limit = Number(ctx.config.maxTrials);
    const history = jsonArray(state.history);
    while (!state.stopReason && history.length < limit) {
      await ctx.session.run('trial', async () => {
        const proposal = await ctx.invoke(
          'proposer',
          {
            action: 'suggest',
            stateRef: state.searchStateRef,
          },
          { step: 'propose' },
        );
        if (!proposal.work) {
          state.searchStateRef = proposal.stateRef;
          state.stopReason = jsonObject(proposal.result).reason;
          return;
        }
        const work = jsonObject(proposal.work);
        const evaluation = jsonObject(jsonArray(work.evaluations)[0]);
        const { measurementRef, decisionRef } = await trial(
          ctx,
          parent,
          evaluation.candidateRef,
          work.parameters,
        );
        // Rejected trials also inform the next search distribution.
        const feedback = await ctx.invoke(
          'proposer',
          {
            action: 'observe',
            stateRef: proposal.stateRef,
            workId: work.id,
            feedback: {
              kind: 'evaluation',
              measurementRefs: [measurementRef],
              decisionRef,
            },
          },
          { step: 'observe' },
        );
        state.searchStateRef = feedback.stateRef;
        ctx.reportProgress({
          name: 'trials',
          current: history.length,
          total: limit,
        });
      });
    }
    return {
      ...result(ctx, parent, state.stopReason ?? 'max-trials'),
      searchStateRef: state.searchStateRef,
    };
  },
});
