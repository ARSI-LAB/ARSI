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

import type {
  GymInput,
  GymOutput,
  OperationDefinition,
} from '../../contracts/index.js';
import { gymContract } from '../../contracts/plugin-types/index.js';
import { gymPluginConfigSchema, type GymPluginConfig } from './schema.js';
import { createGymOperation } from './service.js';

export const gymDefinition: OperationDefinition<
  GymInput,
  GymOutput,
  GymPluginConfig
> = {
  id: 'evaluator.gym',
  description:
    'Use separate evaluate and promote bindings. One promotion can charge two evaluationRuns for sequential challenger and original holdouts. Both modes expand environment references such as ${GYM_BASE_URL} in baseUrl.',
  contract: gymContract,
  configSchema: gymPluginConfigSchema,
  create: (config, context) => createGymOperation(config, context),
};
