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
import { configSchema, outputSchema } from './schemas.js';
import { baseline } from '../search.js';

export default definePolicy({
  id: 'policy.parameter-agent',
  description:
    'Search configuration candidates with Agent proposals, measured selection and optional runtime evolution.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: { candidateRef: { type: 'string', minLength: 1 } },
  },
  configSchema,
  outputSchema,
  require: {
    proposer: 'contract.proposer',
    evaluator: 'contract.inferencebench',
    selector: 'contract.selector-metrics',
    agent: 'contract.agent',
  },
  defaults: {
    bindings: {
      agent: { plugin: 'agent.codex' },
      proposer: {
        plugin: 'proposer.agent',
        config: {
          agentRef: 'agent',
          prompt: './prompt.md',
          evidenceView: 'training-summary',
        },
      },
      selector: {
        plugin: 'selector.inference',
        config: { metric: 'requestThroughput', direction: 'maximize' },
      },
    },
  },
  async run(ctx) {
    const { state, config } = ctx;
    const initial = await baseline(ctx);
    const limit = Number(config.maxTrials);
    state.incumbent ??= initial;
    state.measurement ??= state.baselineMeasurement;
    state.feasible ??= state.baselineFeasible;
    state.proposalRounds ??= 0;
    const trials = jsonArray((state.trials ??= []));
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
    const pending = jsonArray((state.pending ??= []));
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
        const proposal = await ctx.invoke(
          'proposer',
          {
            parent: state.incumbent,
            goal: config.goal,
            maxCandidates,
            evidenceRefs: [
              state.baselineMeasurement,
              ...trials.map((t) => jsonObject(t).measurementRef),
            ],
            sources: [
              { candidateRef: initial },
              ...trials.map((t) => ({
                candidateRef: jsonObject(t).candidateRef,
              })),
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
          },
          { step: 'propose' },
        );
        state.previousNoChangeReason =
          proposal.status === 'no-change' ? proposal.rationale : null;
        if (proposal.status !== 'no-change') {
          const candidates =
            proposal.status === 'batch'
              ? jsonArray(proposal.candidates)
              : [proposal];
          pending.push(
            ...candidates
              .slice(0, maxCandidates)
              .map((item) => jsonObject(item).candidateRef),
          );
          await ctx.checkpoint('proposed');
        }
      }
      while (pending.length) {
        const candidateRef = pending[0];
        const { measurementRef } = await ctx.invoke(
          'evaluator',
          {
            candidateRef,
          },
          { step: 'evaluate' },
        );
        const { accepted, candidateFeasible, reason } = await ctx.invoke(
          'selector',
          {
            incumbentMeasurementRef: state.measurement,
            candidateMeasurementRef: measurementRef,
          },
          { step: 'select' },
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
