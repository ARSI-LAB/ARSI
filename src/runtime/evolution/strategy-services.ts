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
  Binding as BindingData,
  JsonObject,
  JsonValue,
  OperationDefinition,
} from '../../contracts/index.js';
import { digest } from '../../shared/json.js';
import type { Recipe } from '../loaders/recipe.js';
import type { Registry } from '../registry/index.js';

const serviceField =
  /^(?:baseurl|apibase|apibaseurl|apiurl|endpoint|endpointurl|serviceurl|apikey|apikeyenv|credentials?|accesstoken|authtoken|bearertoken|authorization|password|clientsecret|secret|token)$/;

/** Keep an endpoint and its credential together, including each named SDK service. */
function authorities(
  definition: OperationDefinition,
  config: JsonObject,
): string[] {
  // A local plugin's private configuration does not grant any Runtime service.
  // Its calls to registered bindings still use the checked graph.
  if (definition.id.startsWith('local.')) return [];
  const agent = definition.contract.id === 'contract.agent';
  const grants: string[] = [];
  const visit = (value: JsonValue) => {
    if (!value || typeof value !== 'object') return;
    const fields: JsonObject = {};
    for (const [name, child] of Object.entries(value)) {
      const key = name.toLowerCase().replace(/[-_]/g, '');
      if (
        serviceField.test(key) ||
        // Native Agent options can select a different provider or endpoint.
        (agent && (key === 'executable' || key === 'options'))
      ) {
        fields[name] = child;
      } else if (key === 'model' && typeof child === 'string') {
        // Literal model selection is editable. Resolving a new environment
        // variable through the model name would confer additional authority.
        for (const ref of child.match(/\$\{[A-Za-z_][A-Za-z0-9_]*\}/g) ?? [])
          grants.push(digest({ plugin: definition.id, modelRef: ref }));
      } else visit(child);
    }
    if (Object.keys(fields).length)
      grants.push(digest({ plugin: definition.id, fields }));
  };
  visit(config);
  return grants;
}

/** Capture grants once. Later revisions can remove a binding without losing the original grant. */
export function serviceGrants(recipe: Recipe): string[] {
  const allowed = new Set<string>();
  for (const [name, binding] of Object.entries(recipe.bindings)) {
    if (name.startsWith('_')) continue;
    for (const grant of authorities(binding.definition, binding.config))
      allowed.add(grant);
  }
  return [...allowed].sort();
}

export function assertServiceAuthority(
  grants: readonly string[],
  bindings: Record<string, BindingData>,
  registry: Registry,
): void {
  const allowed = new Set(grants);
  for (const [name, binding] of Object.entries(bindings)) {
    const requested = authorities(registry.get(binding.plugin), binding.config);
    if (requested.some((grant) => !allowed.has(grant)))
      throw new Error(
        'Binding ' +
          name +
          ' changes a protected managed service address or credential',
      );
  }
}
