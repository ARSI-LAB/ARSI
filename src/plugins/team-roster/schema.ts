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

import type { JsonSchema, TeamOutput } from '../../contracts/index.js';
import {
  rosterSchema,
  memberFields,
} from '../../contracts/plugin-types/team.js';

export type TeamConfig = Pick<TeamOutput, 'members'>;

export const configSchema: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['members'],
  properties: {
    members: {
      ...rosterSchema,
      additionalProperties: {
        ...rosterSchema.additionalProperties,
        properties: {
          ...memberFields,
          model: { enum: ['standard', 'reasoning'], default: 'standard' },
        },
      },
    },
  },
};
