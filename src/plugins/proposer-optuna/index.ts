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
  OperationDefinition,
  IterativeProposerInput,
  IterativeProposerOutput,
} from '../../contracts/index.js';
import { iterativeProposerContract } from '../../contracts/plugin-types/proposer-iterative.js';
import { configSchema, type OptunaConfig } from './schema.js';
import { createOptunaProposer } from './service.js';
export const optunaProposerDefinition: OperationDefinition<
  IterativeProposerInput,
  IterativeProposerOutput,
  OptunaConfig
> = {
  id: 'proposer.optuna',
  description: 'Propose parameter candidates using Optuna optimization.',
  contract: iterativeProposerContract,
  configSchema,
  create: createOptunaProposer,
};
