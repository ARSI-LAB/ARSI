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
import {
  singleProposerInputSchema,
  singleProposerOutputSchema,
  type ProposerInput,
  type SingleProposerOutput,
} from './proposer.js';

export type IterativeProposerWork =
  | {
      kind: 'evaluation';
      id: string;
      /** An empty list acknowledges work that requires no external evaluation. */
      evaluations: { candidateRef: string; taskIds?: string[] }[];
      parameters?: JsonObject;
    }
  | ({
      kind: 'proposal';
      id: string;
      parentRefs: string[];
      taskIds: string[];
    } & (
      | {
          proposalInput: Omit<ProposerInput, 'maxCandidates' | 'observations'>;
          proposalResult: null;
        }
      | { proposalInput: null; proposalResult: SingleProposerOutput }
    ));

export type IterativeProposerFeedback =
  | {
      kind: 'evaluation';
      /** Measurements follow the order of the requested evaluations. */
      measurementRefs: string[];
      decisionRef?: string;
    }
  | {
      kind: 'proposal';
      parentMeasurementRefs: string[];
      proposal: SingleProposerOutput;
      proposalMeasurementRef: string | null;
    };

/**
 * Iterative proposers own their algorithm and immutable state artifacts.
 * Policies execute requested work and return feedback with its opaque work ID.
 * Continue with the returned stateRef, including after checkpoint recovery.
 * Suggest starts another attempt; observe can request further work for it.
 */
export type IterativeProposerInput =
  | {
      action: 'initialize';
      parent: string;
      feedbackTaskIds?: string[];
      selectionTaskIds?: string[];
    }
  | { action: 'suggest'; stateRef: string }
  | {
      action: 'observe';
      stateRef: string;
      workId: string;
      feedback: IterativeProposerFeedback;
    };

export type IterativeProposerOutput = {
  stateRef: string;
  done: boolean;
  /** Algorithm attempt limit, or null when the Policy supplies its own bound. */
  iterationLimit: number | null;
  work: IterativeProposerWork | null;
  /** Final implementation-specific deliverable; null while iteration is active. */
  result: JsonObject | null;
};

const ref = { type: 'string', minLength: 1 };
const refs = (minItems: number): JsonObject => ({
  type: 'array',
  minItems,
  uniqueItems: true,
  items: ref,
});
const shape = (
  properties: JsonObject,
  required = Object.keys(properties),
): JsonObject => ({
  type: 'object',
  additionalProperties: false,
  required,
  properties,
});
const proposalWork = {
  kind: { const: 'proposal' },
  id: ref,
  parentRefs: refs(1),
  taskIds: refs(1),
};

export const iterativeProposerContract = defineContract({
  id: 'contract.proposer-iterative',
  input_schema: {
    oneOf: [
      {
        ...shape(
          {
            action: { const: 'initialize' },
            parent: ref,
            feedbackTaskIds: refs(1),
            selectionTaskIds: refs(1),
          },
          ['action', 'parent'],
        ),
        dependencies: {
          feedbackTaskIds: ['selectionTaskIds'],
          selectionTaskIds: ['feedbackTaskIds'],
        },
      },
      shape({ action: { const: 'suggest' }, stateRef: ref }),
      shape({
        action: { const: 'observe' },
        stateRef: ref,
        workId: ref,
        feedback: {
          oneOf: [
            shape(
              {
                kind: { const: 'evaluation' },
                measurementRefs: { type: 'array', items: ref },
                decisionRef: ref,
              },
              ['kind', 'measurementRefs'],
            ),
            shape({
              kind: { const: 'proposal' },
              parentMeasurementRefs: { type: 'array', items: ref },
              proposal: singleProposerOutputSchema,
              proposalMeasurementRef: { type: ['string', 'null'] },
            }),
          ],
        },
      }),
    ],
  },
  output_schema: shape({
    stateRef: ref,
    done: { type: 'boolean' },
    iterationLimit: { type: ['integer', 'null'], minimum: 0 },
    work: {
      oneOf: [
        { type: 'null' },
        shape(
          {
            kind: { const: 'evaluation' },
            id: ref,
            evaluations: {
              type: 'array',
              items: shape({ candidateRef: ref, taskIds: refs(1) }, [
                'candidateRef',
              ]),
            },
            parameters: { type: 'object' },
          },
          ['kind', 'id', 'evaluations'],
        ),
        shape({
          ...proposalWork,
          proposalInput: singleProposerInputSchema,
          proposalResult: { type: 'null' },
        }),
        shape({
          ...proposalWork,
          proposalInput: { type: 'null' },
          proposalResult: singleProposerOutputSchema,
        }),
      ],
    },
    result: { anyOf: [{ type: 'null' }, { type: 'object' }] },
  }),
});
