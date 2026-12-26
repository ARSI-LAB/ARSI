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

import type { OperationDefinition } from '../../contracts/index.js';
import {
  gridProposerContract,
  type GridProposerInput,
  type GridProposerOutput,
} from '../../contracts/plugin-types/proposer-grid.js';
import { configSchema, type GridProposerConfig } from './schema.js';
import { createGridProposer } from './service.js';

export const gridProposerDefinition: OperationDefinition<
  GridProposerInput,
  GridProposerOutput,
  GridProposerConfig
> = {
  id: 'proposer.grid',
  description: 'Propose parameter candidates from a deterministic grid.',
  contract: gridProposerContract,
  configSchema,
  create: createGridProposer,
};
