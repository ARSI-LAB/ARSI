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

import { readFile } from 'node:fs/promises';
import { findPackageJSON } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { JsonObject } from '../../contracts/index.js';
import type { Registry } from '../../runtime/registry/index.js';
import { object, string } from '../../shared/json.js';

const builtins = fileURLToPath(new URL('../../policies/', import.meta.url));

/** Discovery must not import or inspect registered Strategy sources. */
export async function bundledMetadata(
  kind: 'policies' | 'templates',
): Promise<JsonObject> {
  const manifest = findPackageJSON(import.meta.url);
  if (!manifest) throw new Error('Missing RSI package manifest');
  const file = join(dirname(manifest), 'dist/policy-catalog.json');
  return object(object(JSON.parse(await readFile(file, 'utf8')))[kind]);
}

/** Compatibility denotes declared contract slots, not measured task suitability. */
export async function describeCatalog(
  registry: Registry,
): Promise<{ plugins: JsonObject[]; policies: JsonObject[] }> {
  const catalog = registry.catalog();
  const metadata = await bundledMetadata('policies');
  const policies = catalog.policies.map((id): JsonObject => {
    if (!Object.hasOwn(metadata, id)) return { id };
    const entry = object(metadata[id]);
    if (registry.policy(id) !== join(builtins, string(entry.directory)))
      return { id };
    const policy = object(entry.policy);
    const requirements = object(policy.require);
    return {
      id,
      description: policy.description ?? null,
      input_schema: policy.input_schema,
      defaultedInputs: Object.keys(object(policy.input)),
      output_schema: policy.output_schema,
      config_schema: policy.config_schema,
      require: Object.fromEntries(
        Object.entries(requirements).map(([binding, raw]) => {
          const declaration = object(raw);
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
      defaults: policy.defaults,
    };
  });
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
          Object.entries(object(policy.require ?? {}))
            .filter(([, slot]) => object(slot).contract === plugin.contract.id)
            .map(([binding]) => ({ policy: policy.id, binding })),
        ),
      };
    }),
    policies,
  };
}
