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

export type TeamMember = {
  focus: string;
  model: string;
};
export type TeamOutput = {
  revision: string;
  members: Record<string, TeamMember>;
};

const memberIdSchema = {
  type: 'string',
  pattern: '^[a-zA-Z][a-zA-Z0-9_-]{0,63}$',
  not: { enum: ['constructor', 'prototype'] },
};
export const memberFields = {
  focus: { type: 'string', pattern: '\\S', maxLength: 2000 },
  model: { type: 'string', minLength: 1 },
};
export const rosterSchema = {
  type: 'object',
  minProperties: 1,
  propertyNames: memberIdSchema,
  additionalProperties: {
    type: 'object',
    additionalProperties: false,
    properties: memberFields,
    required: ['focus', 'model'],
  },
};

export const teamContract = defineContract({
  id: 'contract.team',
  input_schema: { type: 'object', additionalProperties: false },
  output_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['revision', 'members'],
    properties: {
      revision: { type: 'string', minLength: 1 },
      members: rosterSchema,
    },
  },
});
