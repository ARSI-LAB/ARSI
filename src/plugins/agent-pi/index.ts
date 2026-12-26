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
  AgentInput,
  AgentOutput,
  OperationDefinition,
} from '../../contracts/index.js';
import { configSchema, type AgentPiConfig } from './schema.js';
import { agentContract } from '../../contracts/plugin-types/index.js';
import { createAgentPi } from './service.js';
export const piDefinition: OperationDefinition<
  AgentInput,
  AgentOutput,
  AgentPiConfig
> = {
  id: 'agent.pi',
  description: 'Execute agent tasks through the Pi coding agent backend.',
  contract: agentContract,
  configSchema,
  create: createAgentPi,
};
