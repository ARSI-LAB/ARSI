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

export type ReflectionInput = {
  draftId?: string;
  parentRevisionRefs: Record<string, string>;
  resourceRef: string;
  goal: string;
  evidenceRefs: string[];
  editConstraints: JsonObject;
};
export type ReflectionOutput =
  | {
      status: 'proposed';
      proposal: {
        draftId?: string;
        parentRevisionRefs: Record<string, string>;
        resourceRef: string;
        changeRef: string;
      };
      reason: string;
    }
  | { status: 'no-change'; proposal: null; reason: string };

export const reflectionContract = defineContract({
  id: 'contract.reflection',
  input_schema: {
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
      draftId: { type: 'string', minLength: 1 },
      parentRevisionRefs: {
        additionalProperties: {
          minLength: 1,
          type: 'string',
        },

        type: 'object',
      },
      resourceRef: {
        minLength: 1,
        type: 'string',
      },
    },
    anyOf: [
      { required: ['draftId'] },
      { properties: { parentRevisionRefs: { minProperties: 1 } } },
    ],
    required: [
      'parentRevisionRefs',
      'resourceRef',
      'goal',
      'evidenceRefs',
      'editConstraints',
    ],
    type: 'object',
  },
  output_schema: {
    oneOf: [
      {
        additionalProperties: false,
        properties: {
          proposal: {
            additionalProperties: false,
            properties: {
              changeRef: {
                minLength: 1,
                type: 'string',
              },
              draftId: { type: 'string', minLength: 1 },
              parentRevisionRefs: {
                additionalProperties: {
                  minLength: 1,
                  type: 'string',
                },

                type: 'object',
              },
              resourceRef: {
                minLength: 1,
                type: 'string',
              },
            },
            anyOf: [
              { required: ['draftId'] },
              { properties: { parentRevisionRefs: { minProperties: 1 } } },
            ],
            required: ['parentRevisionRefs', 'resourceRef', 'changeRef'],
            type: 'object',
          },
          reason: {
            type: 'string',
          },
          status: {
            const: 'proposed',
          },
        },
        required: ['status', 'proposal', 'reason'],
        type: 'object',
      },
      {
        additionalProperties: false,
        properties: {
          proposal: {
            type: 'null',
          },
          reason: {
            type: 'string',
          },
          status: {
            const: 'no-change',
          },
        },
        required: ['status', 'proposal', 'reason'],
        type: 'object',
      },
    ],
  },
});
