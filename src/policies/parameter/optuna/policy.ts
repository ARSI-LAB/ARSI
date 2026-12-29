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
import { call, list, record } from '../../shared.js';
import { baseline, result, trial } from '../search.js';

export default definePolicy({
  id: 'policy.parameter-optuna',
  async run(ctx) {
    const { state } = ctx;
    const parent = await baseline(ctx);
    if (!state.searchStateRef) {
      const initialized = await call(ctx, 'initialize', 'proposer', {
        action: 'initialize',
        parent,
      });
      state.searchStateRef = initialized.stateRef;
      await ctx.checkpoint('initialized');
    }
    const limit = Number(ctx.config.maxTrials);
    const history = list(state.history);
    while (!state.stopReason && history.length < limit) {
      await ctx.session.run('trial', async () => {
        const proposal = await call(ctx, 'propose', 'proposer', {
          action: 'suggest',
          stateRef: state.searchStateRef,
        });
        if (!proposal.work) {
          state.searchStateRef = proposal.stateRef;
          state.stopReason = record(proposal.result).reason;
          return;
        }
        const work = record(proposal.work);
        const evaluation = record(list(work.evaluations)[0]);
        const { measurementRef, decisionRef } = await trial(
          ctx,
          evaluation.candidateRef,
          work.parameters,
        );
        // Rejected trials also inform the next search distribution.
        const feedback = await call(ctx, 'observe', 'proposer', {
          action: 'observe',
          stateRef: proposal.stateRef,
          workId: work.id,
          feedback: {
            kind: 'evaluation',
            measurementRefs: [measurementRef],
            decisionRef,
          },
        });
        state.searchStateRef = feedback.stateRef;
        ctx.reportProgress({
          name: 'trials',
          current: history.length,
          total: limit,
        });
      });
    }
    return {
      ...result(ctx, state.stopReason ?? 'max-trials'),
      searchStateRef: state.searchStateRef,
    };
  },
});
