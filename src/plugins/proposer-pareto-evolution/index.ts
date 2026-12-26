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

import {
  iterativeProposerContract,
  type IterativeProposerInput,
  type IterativeProposerOutput,
} from '../../contracts/plugin-types/proposer-iterative.js';
import type { OperationDefinition } from '../../contracts/index.js';
import { configSchema, type ParetoEvolutionConfig } from './schema.js';
import { createParetoEvolutionProposer } from './service.js';

export const paretoEvolutionProposerDefinition: OperationDefinition<
  IterativeProposerInput,
  IterativeProposerOutput,
  ParetoEvolutionConfig
> = {
  id: 'proposer.pareto-evolution',
  description:
    'Maintain a prompt candidate population with Pareto parent sampling, mutation proposals and ancestry-aware crossover.',
  contract: iterativeProposerContract,
  configSchema,
  create: createParetoEvolutionProposer,
};
