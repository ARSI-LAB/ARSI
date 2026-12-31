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

import { cp, mkdir, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundledMetadata } from './catalog.js';
import starters from '../../../skills/arsi/assets/recipes.json' with { type: 'json' };
import type { JsonObject } from '../../contracts/json.js';
import { object, string } from '../../shared/json.js';
import { readYaml } from '../../shared/yaml.js';

const assets = fileURLToPath(
  new URL('../../../skills/arsi/assets/', import.meta.url),
);

async function templates() {
  const metadata = await bundledMetadata('templates');
  return Promise.all(
    starters.map(async ({ pack, file }) => {
      const recipe = await readYaml(join(assets, pack, file));
      const policy = object(metadata[string(recipe.id)]);
      if (object(recipe.policy).id !== policy.id)
        throw new Error('Mismatched bundled Policy for ' + file);
      const pluginDirs = ['extension'];
      if (pack !== 'minimal') pluginDirs.push(pack + '-extension');
      return {
        pack,
        info: {
          id: string(recipe.id),
          description: string(recipe.description),
          file,
          pluginDirs,
          application: string(object(recipe.application).plugin),
          policy: string(policy.id),
          input_schema: object(policy.input_schema),
          output_schema: object(policy.output_schema),
          budget: object(recipe.budget),
        },
      };
    }),
  );
}

export async function listRecipes(): Promise<JsonObject[]> {
  return (await templates()).map(({ info }) => info);
}

export async function exportRecipe(
  id: string,
  target: string,
): Promise<JsonObject> {
  const template = (await templates()).find(({ info }) => info.id === id);
  if (!template)
    throw new Error(
      'Unknown bundled Recipe ' + id + '. See arsi list recipes.',
    );
  const directory = resolve(target);
  await mkdir(directory);
  try {
    const packs = new Set(['minimal', template.pack]);
    for (const pack of packs) {
      const source = join(assets, pack);
      for (const entry of await readdir(source))
        await cp(join(source, entry), join(directory, entry), {
          recursive: true,
          force: false,
          errorOnExist: true,
        });
    }
    return {
      id,
      recipe: join(directory, template.info.file),
      pluginDirs: template.info.pluginDirs.map((dir) => join(directory, dir)),
    };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
