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
  draftId: string;
  parentRevision: string;
  resourceRef: string;
  goal: string;
  evidenceRefs: string[];
  editConstraints: JsonObject;
};

/** Describes the draft only. The Runtime records submission through submitStrategy. */
export type ReflectionOutput = {
  status: 'edited' | 'no-change';
  reason: string;
};

const text = { type: 'string', minLength: 1 };
export const reflectionContract = defineContract({
  id: 'contract.reflection',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      draftId: text,
      parentRevision: text,
      resourceRef: text,
      goal: text,
      evidenceRefs: { type: 'array', items: text },
      editConstraints: { type: 'object' },
    },
    required: [
      'draftId',
      'parentRevision',
      'resourceRef',
      'goal',
      'evidenceRefs',
      'editConstraints',
    ],
  },
  output_schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      status: { enum: ['edited', 'no-change'] },
      reason: text,
    },
    required: ['status', 'reason'],
  },
});
