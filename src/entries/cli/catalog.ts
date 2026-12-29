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

import { dirname, join } from 'node:path';
import type { JsonObject } from '../../contracts/index.js';
import type { Registry } from '../../runtime/registry/index.js';
import { readPolicyDocument } from '../../runtime/loaders/document.js';
import { exists, strategyEntry } from '../../runtime/loaders/strategy-files.js';
import { object, string } from '../../shared/json.js';

/** Discovery reads only static metadata. Module evaluation belongs to a trusted load. */
export async function strategyMetadata(directory: string): Promise<JsonObject> {
  const path = join(dirname(await strategyEntry(directory)), 'definition.yaml');
  return (await exists(path))
    ? object(await readPolicyDocument(path, [], undefined, directory))
    : {};
}

/** Compatibility denotes declared contract slots, not measured task suitability. */
export async function describeCatalog(
  registry: Registry,
): Promise<{ plugins: JsonObject[]; policies: JsonObject[] }> {
  const catalog = registry.catalog();
  const policies = await Promise.all(
    catalog.policies.map(async (id) => {
      const policy = await strategyMetadata(registry.policy(id));
      const requirements = object(policy.require ?? {});
      return {
        id,
        description: policy.description ?? null,
        input_schema: policy.inputSchema ??
          policy.input_schema ?? { type: 'object' },
        defaultedInputs: Object.keys(object(policy.input ?? {})),
        output_schema: policy.outputSchema ?? policy.output_schema ?? true,
        config_schema: policy.configSchema ??
          policy.config_schema ?? { type: 'object' },
        require: Object.fromEntries(
          Object.entries(requirements).map(([binding, raw]) => {
            const declaration =
              typeof raw === 'string' ? { contract: raw } : object(raw);
            const contract = string(declaration.contract);
            return [
              binding,
              {
                ...declaration,
                contract,
                plugins: catalog.plugins.filter(
                  (id) => registry.get(id).contract.id === contract,
                ),
              },
            ];
          }),
        ),
        defaults: policy.defaults ?? {},
      };
    }),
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
        compatiblePolicies: policies.flatMap((policy) =>
          Object.entries(policy.require)
            .filter(([, slot]) => slot.contract === plugin.contract.id)
            .map(([binding]) => ({ policy: policy.id, binding })),
        ),
      };
    }),
    policies,
  };
}
