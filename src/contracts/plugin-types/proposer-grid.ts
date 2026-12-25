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

export type GridProposerInput = { parent: string; cursor: number };
export type GridProposerOutput =
  | {
      status: 'candidate';
      candidateRef: string;
      parameters: JsonObject;
      nextCursor: number;
      totalCandidates: number;
    }
  | { status: 'exhausted'; nextCursor: number; totalCandidates: number };

const cursor = { type: 'integer', minimum: 0 };
export const gridProposerContract = defineContract({
  id: 'contract.proposer-grid',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    properties: { parent: { type: 'string', minLength: 1 }, cursor },
    required: ['parent', 'cursor'],
  },
  output_schema: {
    oneOf: [
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { const: 'candidate' },
          candidateRef: { type: 'string', minLength: 1 },
          parameters: {
            type: 'object',
            additionalProperties: true,
          },
          nextCursor: cursor,
          totalCandidates: { type: 'integer', minimum: 1 },
        },
        required: [
          'status',
          'candidateRef',
          'parameters',
          'nextCursor',
          'totalCandidates',
        ],
      },
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { const: 'exhausted' },
          nextCursor: cursor,
          totalCandidates: { type: 'integer', minimum: 1 },
        },
        required: ['status', 'nextCursor', 'totalCandidates'],
      },
    ],
  },
});
