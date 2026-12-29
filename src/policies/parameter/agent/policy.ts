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
import { baseline } from '../search.js';

export default definePolicy({
  id: 'policy.parameter-agent',
  async run(ctx) {
    const { state, config } = ctx;
    const initial = await baseline(ctx);
    const limit = Number(config.maxTrials);
    state.incumbent ??= initial;
    state.measurement ??= state.baselineMeasurement;
    state.feasible ??= state.baselineFeasible;
    state.proposalRounds ??= 0;
    const trials = list((state.trials ??= []));
    const result = () => ({
      status: state.feasible ? 'selected' : 'no-feasible-configuration',
      stopReason:
        trials.length >= limit
          ? 'max-trials'
          : Number(state.proposalRounds) >= limit
            ? 'max-proposal-rounds'
            : null,
      baselineCandidateRef: initial,
      baselineMeasurementRef: state.baselineMeasurement,
      candidateRef: state.incumbent,
      measurementRef: state.measurement,
      candidateFeasible: state.feasible,
      trials,
    });
    const pending = list((state.pending ??= []));
    while (
      pending.length ||
      (trials.length < limit && Number(state.proposalRounds) < limit)
    ) {
      const saved = ctx.session.resumable;
      if (saved) await ctx.session.resume(saved.id);
      else await ctx.session.start('proposal');
      if (!pending.length) {
        const maxCandidates = Math.min(
          Number(config.candidatesPerRound),
          limit - trials.length,
        );
        const proposal = await call(ctx, 'propose', 'proposer', {
          parent: state.incumbent,
          goal: config.goal,
          maxCandidates,
          evidenceRefs: [
            state.baselineMeasurement,
            ...trials.map((t) => record(t).measurementRef),
          ],
          sources: [
            { candidateRef: initial },
            ...trials.map((t) => ({ candidateRef: record(t).candidateRef })),
          ],
          observations: {
            baselineCandidateRef: initial,
            baselineMeasurementRef: state.baselineMeasurement,
            incumbentMeasurementRef: state.measurement,
            trials,
            selection: config.selection,
            previousNoChangeReason: state.previousNoChangeReason ?? null,
          },
          editConstraints: {
            allowedPaths: [config.parameterFile],
            maxChangedFiles: 1,
          },
        });
        state.previousNoChangeReason =
          proposal.status === 'no-change' ? proposal.rationale : null;
        if (proposal.status !== 'no-change') {
          const candidates =
            proposal.status === 'batch'
              ? list(proposal.candidates)
              : [proposal];
          pending.push(
            ...candidates
              .slice(0, maxCandidates)
              .map((item) => record(item).candidateRef),
          );
          await ctx.checkpoint('proposed');
        }
      }
      while (pending.length) {
        const candidateRef = pending[0];
        const { measurementRef } = await call(ctx, 'evaluate', 'evaluator', {
          candidateRef,
        });
        const { accepted, candidateFeasible, reason } = await call(
          ctx,
          'select',
          'selector',
          {
            incumbentMeasurementRef: state.measurement,
            candidateMeasurementRef: measurementRef,
          },
        );
        trials.push({
          candidateRef,
          measurementRef,
          status: 'measured',
          accepted,
          candidateFeasible,
          reason,
        });
        if (accepted) {
          state.incumbent = candidateRef;
          state.measurement = measurementRef;
          state.feasible = candidateFeasible;
        }
        pending.shift();
        if (pending.length) {
          state.partialOutput = result();
          await ctx.checkpoint('trial');
        }
      }
      state.proposalRounds = Number(state.proposalRounds) + 1;
      state.partialOutput = result();
      ctx.reportProgress({
        name: 'trials',
        current: trials.length,
        total: limit,
      });
      await ctx.session.end();
    }
    return result();
  },
});
