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
import {
  runtimeEvolutionEvidenceViews,
  type RuntimeEvolutionEvidenceView,
} from '../runtime-evolution.js';

type Author = { author: string; attempt?: number; teamRevision?: string };
export type BoardEntry = Author & {
  id: string;
  createdAt: string;
  content: string;
};
export type BoardInput = {
  // The caller numbers requests so that repeated reads within one call stay fresh.
  sequence: number;
  view: RuntimeEvolutionEvidenceView;
} & (
  | { op: 'read'; limit?: number }
  | ({ op: 'post'; content: string } & Author)
);
export type BoardOutput = { id: string } | { entries: BoardEntry[] };

const text = { type: 'string', minLength: 1 };
const sequence = { type: 'integer', minimum: 1 };
const scope = { sequence, view: { enum: [...runtimeEvolutionEvidenceViews] } };
const author = { author: text, attempt: sequence, teamRevision: text };
export const boardContent = { type: 'string', pattern: '\\S', maxLength: 1000 };
export const boardLimit = { type: 'integer', minimum: 1, maximum: 20 };

export const boardContract = defineContract({
  id: 'contract.board',
  input_schema: {
    oneOf: [
      {
        type: 'object',
        additionalProperties: false,
        required: ['op', 'sequence', 'view'],
        properties: { ...scope, op: { const: 'read' }, limit: boardLimit },
      },
      {
        type: 'object',
        additionalProperties: false,
        required: ['op', 'sequence', 'view', 'author', 'content'],
        properties: {
          ...scope,
          op: { const: 'post' },
          ...author,
          content: boardContent,
        },
      },
    ],
  },
  output_schema: {
    oneOf: [
      {
        type: 'object',
        additionalProperties: false,
        required: ['id'],
        properties: { id: text },
      },
      {
        type: 'object',
        additionalProperties: false,
        required: ['entries'],
        properties: {
          entries: {
            type: 'array',
            maxItems: boardLimit.maximum,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['id', 'createdAt', 'author', 'content'],
              properties: {
                id: text,
                createdAt: text,
                ...author,
                content: boardContent,
              },
            },
          },
        },
      },
    ],
  },
});
