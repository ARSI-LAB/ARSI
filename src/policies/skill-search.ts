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

import type { JsonObject, JsonValue, PolicyContext } from 'arsi/policy';
import {
  piAgentBinding,
  successSelector,
  call,
  initialCandidate,
  list,
  record,
} from './shared.js';

export function skillConfigSchema(mode: 'gym' | 'wiki'): JsonObject {
  const ids = {
    type: 'array',
    items: { type: 'string', minLength: 1 },
    minItems: 1,
    uniqueItems: true,
  };
  const splits: JsonObject = { trainTaskIds: ids, validationTaskIds: ids };
  if (mode === 'wiki')
    splits.testTaskIds = {
      type: 'array',
      items: { type: 'string', minLength: 1 },
      uniqueItems: true,
      default: [],
    };
  return {
    type: 'object',
    properties: {
      maxRounds: { type: 'integer', minimum: 0, maximum: 100000, default: 3 },
      stopAtScore: { type: ['number', 'null'], default: null },
      dataset: {
        type: 'object',
        properties: splits,
        required: Object.keys(splits),
        additionalProperties: false,
      },
    },
    required: ['dataset'],
    additionalProperties: false,
  };
}

export function skillDefaults(
  prompt: string,
  finalStep: 'promotion' | 'test',
): JsonObject {
  return {
    memory: {
      evidence: {
        excludeSteps: ['baseline', 'baseline_score', 'validate', finalStep],
      },
    },
    reflection: { configFile: './reflection.yaml' },
    bindings: {
      agent: piAgentBinding,
      proposer: {
        plugin: 'proposer.agent',
        config: {
          agentRef: 'agent',
          prompt,
          evidenceView: 'training-summary',
        },
      },
      selector: successSelector,
    },
  };
}

const goal =
  'Improve reusable skills using observed training outcomes and Wiki evidence, while preserving unrelated behavior.';

export async function searchSkills(
  ctx: PolicyContext,
  mode: 'gym' | 'wiki',
): Promise<void> {
  const { state, config } = ctx;
  const dataset = record(config.dataset);
  const train = list(dataset.trainTaskIds);
  const validation = list(dataset.validationTaskIds);
  const taskIds = [...train, ...validation, ...list(dataset.testTaskIds ?? [])];
  if (new Set(taskIds).size !== taskIds.length)
    throw new Error(
      'Task split overlap: duplicate task IDs across training, validation or test',
    );
  const evaluate = async (
    name: string,
    candidateRef: JsonValue,
    taskIds: JsonValue[],
  ) => {
    const input: JsonObject = { candidateRef, taskIds };
    if (mode === 'gym') input.action = 'evaluate';
    const result = await call(ctx, name, 'evaluator', input);
    return result.measurementRef;
  };
  if (!state.initialMeasurement) {
    state.incumbent = initialCandidate(ctx);
    state.initialMeasurement = await evaluate(
      'baseline',
      state.incumbent,
      validation,
    );
    state.measurement = state.initialMeasurement;
    state.round = 0;
    if (config.stopAtScore != null) {
      const profile = await call(ctx, 'baseline_score', 'selector', {
        incumbentMeasurementRef: state.measurement,
        candidateMeasurementRef: state.measurement,
      });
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
      const proposal = await call(ctx, 'propose', 'proposer', {
        parent: state.incumbent,
        goal,
        evidenceRefs: [evidence],
      });
      if (proposal.status !== 'no-change') {
        const measured = await evaluate(
          'validate',
          proposal.candidateRef,
          validation,
        );
        const choice = await call(ctx, 'select', 'selector', {
          incumbentMeasurementRef: state.measurement,
          candidateMeasurementRef: measured,
        });
        state.score = choice.selectedValue;
        // Gym sends feasible ties to its locked holdout for the final decision.
        const advanceTie =
          mode === 'gym' &&
          choice.candidateFeasible &&
          choice.candidateValue === choice.incumbentValue;
        if (choice.accepted || advanceTie) {
          state.incumbent =
            mode === 'gym'
              ? proposal.candidateRef
              : choice.selectedCandidateRef;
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
}
