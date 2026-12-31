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

import type { JsonObject } from '../json.js';
import { defineContract } from '../contract.js';

const maxProposalBatchSize = 6;

export const maxTrainingAnalysisBytes = 8192;
export const trainingFindingFields = [
  'failureClusters',
  'severeRegressions',
  'recurringFailures',
  'previousAttempts',
  'recommendedDirections',
] as const;
const findings = {
  type: 'array',
  items: { type: 'string', minLength: 1, pattern: '[^\\s]' },
  minItems: 1,
};

/** A literal Reflection finding or the exact output of an authorized analyzer call. */
export const trainingAnalysisSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['evidenceRefs'],
  properties: {
    sourceCallId: { type: 'string', pattern: '^call-[a-f0-9]{32}$' },
    evidenceRefs: {
      type: 'array',
      uniqueItems: true,
      minItems: 1,
      items: { type: 'string', pattern: '^measurement-[a-f0-9]{64}$' },
    },
    ...Object.fromEntries(trainingFindingFields.map((key) => [key, findings])),
  },
  anyOf: trainingFindingFields.map((key) => ({ required: [key] })),
};

export type TrainingAnalysis = {
  evidenceRefs: string[];
  sourceCallId?: string;
} & Partial<Record<(typeof trainingFindingFields)[number], string[]>>;

export type ProposerInput = {
  parent: string;
  goal: string;
  evidenceRefs: string[];
  sources?: { candidateRef: string; measurementRef?: string }[];
  observations?: JsonObject & { trainingAnalysis?: TrainingAnalysis };
  editConstraints?: JsonObject;
  maxCandidates?: number;
};

type ProposedCandidate = {
  candidateRef: string;
  diffRef: string;
  rationale: string;
};

export type SingleProposerOutput =
  | ({ status: 'created' } & ProposedCandidate)
  | {
      status: 'no-change';
      candidateRef: string;
      diffRef: null;
      rationale: string;
    };

export type ProposerOutput =
  | SingleProposerOutput
  | { status: 'batch'; candidates: ProposedCandidate[] };

const candidateProperties = {
  candidateRef: { type: 'string', minLength: 1 },
  rationale: { type: 'string' },
};
const diffRefSchema = { type: 'string', minLength: 1 };

function proposalOutputSchema(
  status: 'created' | 'no-change',
  diffRef: JsonObject,
): JsonObject {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['status', 'candidateRef', 'diffRef', 'rationale'],
    properties: { ...candidateProperties, status: { const: status }, diffRef },
  };
}

const createdProposalSchema = proposalOutputSchema('created', diffRefSchema);
const noChangeProposalSchema = proposalOutputSchema('no-change', {
  type: 'null',
});
export const singleProposerOutputSchema = {
  oneOf: [createdProposalSchema, noChangeProposalSchema],
};

export const singleProposerInputSchema: JsonObject & {
  properties: JsonObject;
} = {
  additionalProperties: false,
  properties: {
    editConstraints: {
      type: 'object',
    },
    evidenceRefs: {
      items: {
        minLength: 1,
        type: 'string',
      },
      type: 'array',
    },
    goal: {
      minLength: 1,
      type: 'string',
    },
    parent: {
      minLength: 1,
      type: 'string',
    },
    sources: {
      items: {
        additionalProperties: false,
        properties: {
          candidateRef: {
            minLength: 1,
            type: 'string',
          },
          measurementRef: {
            minLength: 1,
            type: 'string',
          },
        },
        required: ['candidateRef'],
        type: 'object',
      },
      type: 'array',
    },
  },
  required: ['parent', 'goal', 'evidenceRefs'],
  type: 'object',
};

export const proposerContract = defineContract({
  id: 'contract.proposer',
  input_schema: {
    ...singleProposerInputSchema,
    properties: {
      ...singleProposerInputSchema.properties,
      maxCandidates: {
        type: 'integer',
        minimum: 1,
        maximum: maxProposalBatchSize,
      },
      observations: {
        type: 'object',
        properties: { trainingAnalysis: trainingAnalysisSchema },
      },
    },
  },
  output_schema: {
    oneOf: [
      createdProposalSchema,
      {
        type: 'object',
        additionalProperties: false,
        required: ['status', 'candidates'],
        properties: {
          status: { const: 'batch' },
          candidates: {
            type: 'array',
            minItems: 1,
            maxItems: maxProposalBatchSize,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['candidateRef', 'diffRef', 'rationale'],
              properties: { ...candidateProperties, diffRef: diffRefSchema },
            },
          },
        },
      },
      noChangeProposalSchema,
    ],
  },
});
