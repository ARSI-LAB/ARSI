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
import {
  candidateInputSchema,
  call,
  initialCandidate,
  record,
} from '../shared.js';
import {
  searchSkills,
  skillConfigSchema,
  skillDefaults,
} from '../skill-search.js';

export default definePolicy({
  id: 'policy.gym-rsi',
  description:
    'Search on disjoint Gym train_full training and validation tasks. Feasible validation ties advance even when the selector retains the incumbent. Gym compares the final challenger with the original on the locked holdout.',
  inputSchema: candidateInputSchema,
  configSchema: skillConfigSchema('gym'),
  outputSchema: {
    type: 'object',
    properties: {
      candidateRef: { type: 'string', minLength: 1 },
      searchCandidateRef: { type: 'string', minLength: 1 },
      effectiveRef: { type: 'string', minLength: 1 },
      searchMeasurementRef: { type: 'string', minLength: 1 },
      measurementRef: { type: 'string', minLength: 1 },
      promotionDecision: { enum: ['promote', 'keep-incumbent', 'reject'] },
      promotionReason: { type: 'string', minLength: 1 },
      promotionRef: { type: 'string', minLength: 1 },
    },
    required: [
      'candidateRef',
      'searchCandidateRef',
      'effectiveRef',
      'searchMeasurementRef',
      'measurementRef',
      'promotionDecision',
      'promotionReason',
      'promotionRef',
    ],
    additionalProperties: false,
  },
  require: {
    agent: 'contract.agent',
    proposer: 'contract.proposer',
    evaluator: 'contract.gym',
    selector: 'contract.selector-metrics',
    promotion: 'contract.gym',
  },
  defaults: skillDefaults('../wikiskill/proposer.md', 'promotion'),
  async run(ctx) {
    const { state } = ctx;
    const initial = initialCandidate(ctx);
    await searchSkills(ctx, 'gym');
    if (!state.promotion) {
      state.promotion = await call(ctx, 'promotion', 'promotion', {
        action: 'promote',
        candidateRef: state.incumbent,
        incumbentRef: initial,
      });
      await ctx.checkpoint('promotion');
    }
    const promotion = record(state.promotion);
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
  },
});
