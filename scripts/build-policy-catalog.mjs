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

import { mkdir, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { registerBuiltins } from '../src/runtime/builtins.ts';
import { Registry } from '../src/runtime/registry/index.ts';
import { Policy } from '../src/runtime/policy/policy.ts';
import starters from '../skills/arsi/assets/recipes.json' with { type: 'json' };
import { readYaml } from '../src/shared/yaml.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const registry = new Registry();

// Evaluate only explicitly bundled entries, using the same contract checks as Runtime.
async function declaration(directory, expectedId) {
  const entry = join(directory, 'policy.ts');
  const module = await import(pathToFileURL(entry).href);
  const policy = Policy.fromStrategy(module.default, entry, registry);
  if (policy.id !== expectedId)
    throw new Error(
      'Unexpected Policy ID in ' + entry + ', expected ' + expectedId,
    );
  return policy.toJSON();
}

try {
  await registerBuiltins(registry);
  const policies = {};
  for (const id of registry.catalog().policies) {
    const directory = registry.policy(id);
    const policy = await declaration(directory, id);
    policies[id] = {
      directory: relative(join(root, 'src/policies'), directory)
        .split(sep)
        .join('/'),
      policy,
    };
  }
  const templates = {};
  for (const { pack, file, policyFile } of starters) {
    const directory = join(root, 'skills/arsi/assets', pack);
    const recipe = await readYaml(join(directory, file));
    const { id, input_schema, output_schema } = await declaration(
      join(directory, policyFile),
      recipe.policy.id,
    );
    templates[recipe.id] = { id, input_schema, output_schema };
  }
  await mkdir(join(root, 'dist'), { recursive: true });
  await writeFile(
    join(root, 'dist/policy-catalog.json'),
    JSON.stringify({ policies, templates }) + '\n',
  );
} finally {
  await registry.dispose();
}
