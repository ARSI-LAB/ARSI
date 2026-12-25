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

export type GymInput =
  | {
      action: 'evaluate';
      candidateRef: string;
      taskIds: string[];
    }
  | {
      action: 'promote';
      candidateRef: string;
      incumbentRef: string;
    };

export type GymOutput =
  | {
      action: 'evaluate';
      measurementRef: string;
    }
  | {
      action: 'promote';
      decision: 'promote' | 'keep-incumbent' | 'reject';
      reason: string;
      promotionRef: string;
    };

export const gymContract = defineContract({
  id: 'contract.gym',
  input_schema: {
    oneOf: [
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { const: 'evaluate' },
          candidateRef: { type: 'string', minLength: 1 },
          taskIds: {
            type: 'array',
            minItems: 1,
            uniqueItems: true,
            items: { type: 'string', minLength: 1 },
          },
        },
        required: ['action', 'candidateRef', 'taskIds'],
      },
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { const: 'promote' },
          candidateRef: { type: 'string', minLength: 1 },
          incumbentRef: { type: 'string', minLength: 1 },
        },
        required: ['action', 'candidateRef', 'incumbentRef'],
      },
    ],
  },
  output_schema: {
    oneOf: [
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { const: 'evaluate' },
          measurementRef: { type: 'string', minLength: 1 },
        },
        required: ['action', 'measurementRef'],
      },
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { const: 'promote' },
          decision: {
            enum: ['promote', 'keep-incumbent', 'reject'],
          },
          reason: { type: 'string', minLength: 1 },
          promotionRef: { type: 'string', minLength: 1 },
        },
        required: ['action', 'decision', 'reason', 'promotionRef'],
      },
    ],
  },
});
