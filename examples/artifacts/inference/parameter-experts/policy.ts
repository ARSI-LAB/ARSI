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

type Trial = {
  stage: number;
  attempt: number;
  expert: string;
  parent: string;
  status:
    | 'no-change'
    | 'stale'
    | 'duplicate'
    | 'failed'
    | 'accepted'
    | 'rejected';
  duplicateOf?: { stage: number; attempt: number };
  reason: string;
  rationale?: string;
  candidateRef?: string;
  measurementRef?: string;
  decisionRef?: string;
  candidateFeasible?: boolean;
  score?: number | null;
};

type Search = {
  stage: number;
  baseline: string;
  incumbent: string;
  measurement: string;
  feasible: boolean;
  trials: Trial[];
};

export default definePolicy({
  id: 'policy.parameter-experts',
  require: {
    global: 'contract.proposer',
    domainA: 'contract.proposer',
    domainB: 'contract.proposer',
    agent: 'contract.agent',
    agentA: 'contract.agent',
    agentB: 'contract.agent',
    evaluator: 'contract.inferencebench',
    selector: 'contract.selector-metrics',
  },
  configSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      experts: {
        type: 'array',
        items: { type: 'string', enum: ['global', 'domainA', 'domainB'] },
        minItems: 1,
        uniqueItems: true,
        default: ['global', 'domainA', 'domainB'],
      },
      stages: { type: 'integer', minimum: 1, default: 3 },
      attemptsPerStage: { type: 'integer', minimum: 1, default: 4 },
      goal: {
        type: 'string',
        minLength: 1,
        default:
          'Maximize requestThroughput with ttftP90 <= 1000 ms and tpotP90 <= 100 ms.',
      },
    },
  },
  async run(ctx, search?: Search) {
    const { experts, stages, attemptsPerStage, goal } = ctx.config;
    if (attemptsPerStage < experts.length)
      throw new Error(
        'attemptsPerStage must allow one attempt per active expert',
      );

    const initial = ctx.application.initialCandidate;
    if (!search) {
      const { measurementRef } = await ctx.invoke('evaluator', {
        candidateRef: initial,
      });
      const check = await ctx.invoke('selector', {
        incumbentMeasurementRef: measurementRef,
        candidateMeasurementRef: measurementRef,
      });
      return ctx.checkpoint('baseline', {
        stage: 0,
        baseline: measurementRef,
        incumbent: initial,
        measurement: measurementRef,
        feasible: check.candidateFeasible,
        trials: [],
      });
    }

    const state = search;
    state.stage++;
    let started = 0;
    let active = experts.length;
    const share = Math.ceil(attemptsPerStage / experts.length);
    let queue = Promise.resolve(false);

    // Only this queue can use the device or replace the incumbent.
    async function evaluate(
      candidate: Pick<Trial, 'stage' | 'attempt' | 'expert' | 'parent'> & {
        candidateRef: string;
        rationale: string;
      },
    ) {
      if (candidate.parent !== state.incumbent) {
        state.trials.push({
          ...candidate,
          status: 'stale',
          reason: 'Parent superseded before evaluation. No measurement taken.',
        });
        return false;
      }
      // Check at the head of the queue, after any identical in-flight experiment.
      const prior = state.trials.find(
        (trial) =>
          trial.candidateRef === candidate.candidateRef &&
          (trial.status === 'accepted' || trial.status === 'rejected'),
      );
      if (prior) {
        state.trials.push({
          ...candidate,
          status: 'duplicate',
          duplicateOf: { stage: prior.stage, attempt: prior.attempt },
          reason: 'Already measured. ' + prior.reason,
        });
        return false;
      }
      const result = await ctx
        .invoke('evaluator', {
          candidateRef: candidate.candidateRef,
        })
        .catch((error: Error) => {
          state.trials.push({
            ...candidate,
            status: 'failed',
            reason: error.message,
          });
          return null;
        });
      if (!result) return false;
      const choice = await ctx.invoke('selector', {
        incumbentMeasurementRef: state.measurement,
        candidateMeasurementRef: result.measurementRef,
      });
      state.trials.push({
        ...candidate,
        measurementRef: result.measurementRef,
        decisionRef: choice.decisionRef,
        candidateFeasible: choice.candidateFeasible,
        score: choice.candidateValue,
        status:
          choice.candidateValue === null
            ? 'failed'
            : choice.accepted
              ? 'accepted'
              : 'rejected',
        reason: choice.reason,
      });
      if (choice.accepted) {
        state.incumbent = choice.selectedCandidateRef;
        state.measurement = choice.measurementRef;
        state.feasible = choice.candidateFeasible;
      }
      return choice.accepted;
    }

    async function explore(expert: string) {
      if (expert !== 'global' && expert !== 'domainA' && expert !== 'domainB')
        throw new Error('Unknown expert ' + expert);
      let attempts = 0;
      while (started < attemptsPerStage) {
        // Claim one shared slot and snapshot the parent before yielding.
        attempts++;
        const attempt = {
          stage: state.stage,
          attempt: ++started,
          expert,
          parent: state.incumbent,
        };
        const recent = state.trials.slice(-10);
        const proposal = await ctx
          .invoke(expert, {
            parent: attempt.parent,
            goal,
            evidenceRefs: [state.baseline, state.measurement],
            sources: [
              { candidateRef: initial, measurementRef: state.baseline },
              ...recent.flatMap(({ candidateRef, measurementRef }) =>
                candidateRef && measurementRef
                  ? [{ candidateRef, measurementRef }]
                  : [],
              ),
            ],
            observations: {
              ...attempt,
              incumbentMeasurementRef: state.measurement,
              recent,
              feedback:
                state.trials.filter((t) => t.expert === expert).at(-1) ?? null,
            },
            editConstraints: {
              allowedPaths: ['tuning.json'],
              maxChangedFiles: 1,
            },
          })
          .catch((error: Error) => {
            // Only confirmed business rejections reach the Policy. Other failures stop the run.
            state.trials.push({
              ...attempt,
              status: 'failed',
              reason: error.message,
            });
            return null;
          });
        if (!proposal) return;
        if (proposal.status === 'no-change') {
          state.trials.push({
            ...attempt,
            status: 'no-change',
            reason: proposal.rationale,
          });
          return;
        }
        if (proposal.status !== 'created')
          throw new Error('Expected a single candidate from ' + expert);
        const { candidateRef, rationale } = proposal;
        queue = queue.then(() =>
          evaluate({ ...attempt, candidateRef, rationale }),
        );
        const accepted = await queue;
        // Give peers a chance to rebase. A lone expert can use the remaining slots.
        if (active > 1 && (accepted || attempts >= share)) return;
      }
    }

    // Each expert waits for its own result. Only the stage boundary joins everyone.
    await Promise.all(
      experts.map(async (expert) => {
        await explore(expert);
        active--;
      }),
    );
    // Give review one chance to restart a search that produced no changes.
    const stalled =
      state.stage >= 2 &&
      state.trials.every(
        (trial) =>
          trial.stage < state.stage - 1 || trial.status === 'no-change',
      );
    if (!stalled && state.stage < stages)
      return ctx.checkpoint('review', state);
    return {
      status: state.feasible ? 'selected' : 'no-feasible-configuration',
      stopReason: stalled ? 'consecutive-no-change' : 'max-stages',
      stagesCompleted: state.stage,
      baselineCandidateRef: initial,
      baselineMeasurementRef: state.baseline,
      candidateRef: state.incumbent,
      measurementRef: state.measurement,
      candidateFeasible: state.feasible,
      trials: state.trials,
    };
  },
});
