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
  ProposerInput,
  ProposerOutput,
} from '../../contracts/index.js';
import { configSchema, type AgentEditingConfig } from './schema.js';
import { proposerContract } from '../../contracts/plugin-types/index.js';
import { createProposerAgent } from './service.js';
export const proposerDefinition: OperationDefinition<
  ProposerInput,
  ProposerOutput,
  AgentEditingConfig
> = {
  id: 'proposer.agent',
  description: 'Propose candidate edits using an agent.',
  contract: proposerContract,
  configSchema,
  create: createProposerAgent,
};
