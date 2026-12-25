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
  InferencebenchInput,
  InferencebenchOutput,
  OperationDefinition,
} from '../../contracts/index.js';
import { configSchema, type EvaluatorConfig } from './schema.js';
import { inferencebenchContract } from '../../contracts/plugin-types/index.js';
import { createInferencebench } from './service.js';
export const inferencebenchDefinition: OperationDefinition<
  InferencebenchInput,
  InferencebenchOutput,
  EvaluatorConfig
> = {
  id: 'evaluator.inferencebench',
  description:
    'Measure inference instances with the Evaluator SDK InferenceBench.',
  contract: inferencebenchContract,
  configSchema,
  create: createInferencebench,
};
