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
import type { Registry } from '../../runtime/registry/index.js';
import { Policy } from '../../runtime/policy/index.js';

/** Compatibility denotes declared contract slots, not measured task suitability. */
export async function describeCatalog(
  registry: Registry,
): Promise<{ plugins: JsonObject[]; policies: JsonObject[] }> {
  const catalog = registry.catalog();
  const policies = await Promise.all(
    catalog.policies.map(async (id) => ({
      id,
      policy: await Policy.load(registry.policy(id), registry),
    })),
  );
  return {
    plugins: catalog.plugins.map((id) => {
      const plugin = registry.get(id);
      return {
        id,
        description: plugin.description ?? null,
        contract: plugin.contract.id,
        input_schema: plugin.contract.input_schema,
        output_schema: plugin.contract.output_schema,
        config_schema: plugin.configSchema,
        compatiblePolicies: policies.flatMap(({ id, policy }) =>
          Object.entries(policy.requirements)
            .filter(([, contract]) => contract.id === plugin.contract.id)
            .map(([binding]) => ({ policy: id, binding })),
        ),
      };
    }),
    policies: policies.map(({ id, policy }) => ({
      id,
      description: policy.description ?? null,
      input_schema: policy.inputSchema,
      defaultedInputs: Object.keys(policy.inputDefaults),
      output_schema: policy.outputSchema,
      config_schema: policy.configSchema ?? {
        type: 'object',
        additionalProperties: false,
      },
      require: Object.fromEntries(
        Object.entries(policy.requirements).map(([binding, contract]) => [
          binding,
          {
            contract: contract.id,
            ...(Object.hasOwn(policy.bindingSchemas, binding) && {
              binding_schema: policy.bindingSchemas[binding],
            }),
            plugins: catalog.plugins.filter(
              (id) => registry.get(id).contract.id === contract.id,
            ),
          },
        ]),
      ),
      defaults: policy.defaults,
    })),
  };
}
