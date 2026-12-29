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

import { defineContract } from '../contract.js';
import { recordSchema } from '../models/measurement.js';
import { trainingAnalysisSchema, type TrainingAnalysis } from './proposer.js';

export type MeasurementGroup = {
  candidateRef: string;
  measurementRefs: string[];
};
export type ComparisonRole = 'parent' | 'baseline' | 'leader' | 'previous';

/** Comparison roles may share runs. Only the subject can receive this analysis in a proposal. */
export type VerifierInput = {
  subject: MeasurementGroup;
  comparisons?: Partial<Record<ComparisonRole, MeasurementGroup>>;
  goal: string;
  hypothesis?: string;
};

export type VerifierOutput = {
  reportRef: string;
  trainingAnalysis: TrainingAnalysis;
};

const group = recordSchema({
  candidateRef: { type: 'string', minLength: 1 },
  measurementRefs: {
    type: 'array',
    minItems: 1,
    uniqueItems: true,
    items: { type: 'string', pattern: '^measurement-[a-f0-9]{64}$' },
  },
});
const text = { type: 'string', pattern: '\\S', maxLength: 4096 };
export const verifierContract = defineContract({
  id: 'contract.verifier',
  input_schema: recordSchema(
    {
      subject: group,
      comparisons: recordSchema(
        { parent: group, baseline: group, leader: group, previous: group },
        [],
      ),
      goal: text,
      hypothesis: text,
    },
    ['subject', 'goal'],
  ),
  output_schema: recordSchema({
    reportRef: { type: 'string', pattern: '^artifact:[a-f0-9]{64}$' },
    trainingAnalysis: trainingAnalysisSchema,
  }),
});
