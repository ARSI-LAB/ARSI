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

import type { JsonObject } from '../../contracts/index.js';
import { object } from '../../shared/json.js';
import { gymConfigSchema, type GymConfig } from './evaluate/schema.js';
import {
  promotionConfigSchema,
  type GymPromotionConfig,
} from './promotion/schema.js';

export type GymPluginConfig =
  | ({ mode: 'evaluate' } & GymConfig)
  | ({ mode: 'promote' } & GymPromotionConfig);

function withMode(
  schema: JsonObject,
  mode: 'evaluate' | 'promote',
): JsonObject {
  const properties = object(schema.properties, `${mode} config.properties`);
  const required = Array.isArray(schema.required)
    ? schema.required.map((value) => String(value))
    : [];
  return {
    ...schema,
    properties: {
      ...properties,
      mode: { const: mode },
    },
    required: [...required, 'mode'],
  };
}

export const gymPluginConfigSchema: JsonObject = {
  type: 'object',
  oneOf: [
    withMode(gymConfigSchema, 'evaluate'),
    withMode(promotionConfigSchema, 'promote'),
  ],
};
