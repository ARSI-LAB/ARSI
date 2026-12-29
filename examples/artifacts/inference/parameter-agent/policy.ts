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

type Search = {
  baseline: string;
  incumbent: string;
  measurement: string;
  feasible: boolean;
  rounds: number;
  previousNoChangeReason: string | null;
  pending: string[];
  trials: {
    candidateRef: string;
    measurementRef: string;
    accepted: boolean;
    reason: string;
  }[];
};

export default definePolicy({
  id: 'policy.parameter-agent-ts',
  require: {
    proposer: 'contract.proposer',
    evaluator: 'contract.inferencebench',
    selector: 'contract.selector-metrics',
    agent: 'contract.agent',
  },
  configSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      parameterFile: { type: 'string', minLength: 1, default: 'tuning.json' },
      goal: {
        type: 'string',
        minLength: 1,
        default:
          'Improve throughput while preserving the selection constraints.',
      },
      maxTrials: { type: 'integer', minimum: 1, default: 8 },
      evaluationConcurrency: { type: 'integer', minimum: 1, default: 1 },
      candidatesPerRound: {
        type: 'integer',
        minimum: 1,
        maximum: 6,
        default: 4,
      },
    },
  },
  state: { search: null as Search | null },
  async run(ctx) {
    const initial = ctx.application.initialCandidate;
    const limit = ctx.config.maxTrials;
    if (!ctx.state.search) {
      const { measurementRef } = await ctx.invoke('evaluator', {
        candidateRef: initial,
      });
      const feasibility = await ctx.invoke('selector', {
        incumbentMeasurementRef: measurementRef,
        candidateMeasurementRef: measurementRef,
      });
      ctx.state.search = {
        baseline: measurementRef,
        incumbent: initial,
        measurement: measurementRef,
        feasible: feasibility.candidateFeasible,
        rounds: 0,
        pending: [],
        trials: [],
        previousNoChangeReason: null,
      };
      await ctx.checkpoint('baseline');
    }
    const search = ctx.state.search;
    while (search.rounds < limit && search.trials.length < limit) {
      await ctx.session.run('proposal', async () => {
        const maxCandidates = Math.min(
          ctx.config.candidatesPerRound,
          limit - search.trials.length,
        );
        const proposal = await ctx.invoke<'proposer'>('proposer', {
          parent: search.incumbent,
          goal: ctx.config.goal,
          maxCandidates,
          evidenceRefs: [
            search.baseline,
            ...search.trials.map((t) => t.measurementRef),
          ],
          sources: [
            { candidateRef: initial },
            ...search.trials.map(({ candidateRef }) => ({ candidateRef })),
          ],
          observations: {
            trials: search.trials,
            incumbentMeasurementRef: search.measurement,
            previousNoChangeReason: search.previousNoChangeReason,
          },
          editConstraints: {
            allowedPaths: [ctx.config.parameterFile],
            maxChangedFiles: 1,
          },
        });
        search.rounds++;
        search.previousNoChangeReason =
          proposal.status === 'no-change' ? proposal.rationale : null;
        search.pending =
          proposal.status === 'batch'
            ? proposal.candidates
                .slice(0, maxCandidates)
                .map((c) => c.candidateRef)
            : proposal.status === 'created'
              ? [proposal.candidateRef]
              : [];
        const width = ctx.config.evaluationConcurrency;
        for (let offset = 0; offset < search.pending.length; offset += width) {
          const batch = search.pending.slice(offset, offset + width);
          const measurements = await Promise.all(
            batch.map((candidateRef) =>
              ctx.invoke('evaluator', { candidateRef }),
            ),
          );
          // Each selection depends on its predecessor, even when measurements overlap.
          for (const [index, { measurementRef }] of measurements.entries()) {
            const candidateRef = batch[index];
            const choice = await ctx.invoke('selector', {
              incumbentMeasurementRef: search.measurement,
              candidateMeasurementRef: measurementRef,
            });
            search.trials.push({
              candidateRef,
              measurementRef,
              accepted: choice.accepted,
              reason: choice.reason,
            });
            if (choice.accepted) {
              search.incumbent = candidateRef;
              search.measurement = measurementRef;
              search.feasible = choice.candidateFeasible;
            }
          }
        }
        search.pending = [];
      });
    }
    return {
      status: search.feasible ? 'selected' : 'no-feasible-configuration',
      stopReason:
        search.trials.length >= limit ? 'max-trials' : 'max-proposal-rounds',
      baselineCandidateRef: initial,
      baselineMeasurementRef: search.baseline,
      candidateRef: search.incumbent,
      measurementRef: search.measurement,
      candidateFeasible: search.feasible,
      trials: search.trials,
    };
  },
});
