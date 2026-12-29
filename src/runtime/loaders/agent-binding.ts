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

import { agentContract } from '../../contracts/plugin-types/agent.js';
import type { Policy } from '../policy/policy.js';
import type { Registry } from '../registry/index.js';
import { Binding } from './binding.js';

export function isTextOnlyAgent(binding: Binding | undefined): boolean {
  return binding?.pluginId === 'agent.pi' && binding.config.textOnly === true;
}

/** An omitted reference selects the sole declared Agent, if there is one. */
export function selectAgentRef(
  policy: Policy,
  ref: unknown,
  field: string,
): string | undefined {
  if (ref !== undefined) {
    if (
      typeof ref !== 'string' ||
      policy.requirements[ref]?.id !== agentContract.id
    )
      throw new Error(field + ' must select a declared contract.agent binding');
    return ref;
  }
  const agents = Object.entries(policy.requirements).filter(
    ([, contract]) => contract.id === agentContract.id,
  );
  return agents.length === 1 ? agents[0]![0] : undefined;
}

export function defaultAgentBinding(
  name: string,
  registry: Registry,
  directory: string,
): Binding {
  return Binding.resolve({
    name,
    required: agentContract,
    registry,
    override: { declaration: { plugin: 'agent.pi' }, directory },
  });
}
