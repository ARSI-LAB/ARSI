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

import {
  jsonArray,
  jsonObject,
  type JsonObject,
  type JsonValue,
  type PolicyContext,
} from 'arsi/policy';

const goal =
  'Improve reusable skills using observed training outcomes and Wiki evidence, while preserving unrelated behavior.';

export async function searchSkills(ctx: PolicyContext): Promise<JsonObject> {
  const { state, config } = ctx;
  const dataset = jsonObject(config.dataset);
  const train = jsonArray(dataset.trainTaskIds);
  const validation = jsonArray(dataset.validationTaskIds);
  const taskIds = [...train, ...validation];
  if (new Set(taskIds).size !== taskIds.length)
    throw new Error(
      'Task split overlap: duplicate task IDs across training and validation',
    );
  const initial = ctx.input.candidateRef ?? ctx.application.initialCandidate;
  if (typeof initial !== 'string' || !initial)
    throw new Error('Expected an initial candidate reference');
  const evaluate = async (
    step: string,
    candidateRef: JsonValue,
    taskIds: JsonValue[],
  ) => {
    const result = await ctx.invoke(
      'evaluator',
      { action: 'evaluate', candidateRef, taskIds },
      { step },
    );
    return result.measurementRef;
  };
  if (!state.initialMeasurement) {
    state.incumbent = initial;
    state.initialMeasurement = await evaluate(
      'baseline',
      state.incumbent,
      validation,
    );
    state.measurement = state.initialMeasurement;
    state.round = 0;
    if (config.stopAtScore != null) {
      const profile = await ctx.invoke(
        'selector',
        {
          incumbentMeasurementRef: state.measurement,
          candidateMeasurementRef: state.measurement,
        },
        { step: 'baseline_score' },
      );
      state.score = profile.selectedValue;
    }
    await ctx.checkpoint('baseline');
  }

  const limit = Number(config.maxRounds);
  while (
    Number(state.round) < limit &&
    (config.stopAtScore == null ||
      Number(state.score) < Number(config.stopAtScore))
  ) {
    await ctx.session.run('search', async () => {
      const evidence = await evaluate('train', state.incumbent, train);
      const proposal = await ctx.invoke(
        'proposer',
        {
          parent: state.incumbent,
          goal,
          evidenceRefs: [evidence],
        },
        { step: 'propose' },
      );
      if (proposal.status !== 'no-change') {
        const measured = await evaluate(
          'validate',
          proposal.candidateRef,
          validation,
        );
        const choice = await ctx.invoke(
          'selector',
          {
            incumbentMeasurementRef: state.measurement,
            candidateMeasurementRef: measured,
          },
          { step: 'select' },
        );
        state.score = choice.selectedValue;
        // Gym sends feasible ties to its locked holdout for the final decision.
        const advanceTie =
          choice.candidateFeasible &&
          choice.candidateValue === choice.incumbentValue;
        if (choice.accepted || advanceTie) {
          state.incumbent = proposal.candidateRef;
          state.measurement = measured;
        }
      }
      state.round = Number(state.round) + 1;
      ctx.reportProgress({
        name: 'rounds',
        current: state.round,
        total: limit,
      });
    });
  }

  if (!state.promotion) {
    state.promotion = await ctx.invoke(
      'promotion',
      {
        action: 'promote',
        candidateRef: state.incumbent,
        incumbentRef: initial,
      },
      { step: 'promotion' },
    );
    await ctx.checkpoint('promotion');
  }
  const promotion = jsonObject(state.promotion);
  const promoted = promotion.decision === 'promote';
  const candidateRef = promoted ? state.incumbent : initial;
  return {
    candidateRef,
    effectiveRef: candidateRef,
    searchCandidateRef: state.incumbent,
    searchMeasurementRef: state.measurement,
    measurementRef: promoted ? state.measurement : state.initialMeasurement,
    promotionDecision: promotion.decision,
    promotionReason: promotion.reason,
    promotionRef: promotion.promotionRef,
  };
}
