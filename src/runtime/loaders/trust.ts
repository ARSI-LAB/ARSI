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

import { lstat, readFile } from 'node:fs/promises';
import { configPathFields, isResourceUrl } from '../../shared/paths.js';
import { readArtifactFiles } from '../storage/index.js';
import type { RecipeDeclaration } from '../../contracts/recipe.js';
import type { Registry } from '../registry/index.js';
import { digest, freezeSnapshot } from '../../shared/json.js';
import { validate } from '../../shared/schema.js';
export type TrustOptions = Pick<RecipeDeclaration, 'evaluationProtocol'>;
type TrustInput = {
  options: TrustOptions;
  registry: Registry;
  graderResources?: string;
};
export type TrustLock = NonNullable<ReturnType<typeof resolveTrustLock>>;
export async function graderDigest(
  protocol: NonNullable<TrustOptions['evaluationProtocol']>,
  registry: Registry,
): Promise<string> {
  const { plugin, config } = protocol.evaluator;
  const definition = registry.get(plugin);
  const sources: Record<string, string> = {};
  const paths = [
    ...configPathFields(definition.configSchema, config),
    ...(definition.evaluationResources?.(config) ?? []),
  ];
  for (const { reference, pointer, kind } of paths) {
    if (isResourceUrl(reference))
      throw new Error('Official scoring resources require a locked local copy');
    const info = await lstat(reference);
    if (kind === 'directory' && info.isDirectory())
      sources[pointer] = digest({
        reference,
        files: await readArtifactFiles(reference),
      });
    else if (kind === 'file' && info.isFile())
      sources[pointer] = digest({
        reference,
        bytes: (await readFile(reference)).toString('base64'),
      });
    else throw new Error('Invalid official scoring resource ' + pointer);
  }
  return digest({
    sources,
    contract: definition.contract,
    implementation: registry.identity(plugin),
    config,
  });
}
export function resolveTrustLock({
  options,
  registry,
  graderResources,
}: TrustInput) {
  const protocol = options.evaluationProtocol;
  if (!protocol) return;
  if (!graderResources)
    throw new Error('Missing evaluationProtocol scoring resource lock');
  const tasks = Object.values(protocol.splits).flat();
  if (new Set(tasks).size !== tasks.length)
    throw new Error('evaluationProtocol.splits must be disjoint');
  const [low, high] = protocol.scoring.range;
  if (low >= high)
    throw new Error('evaluationProtocol.scoring.range must increase');
  const evaluator = registry.get(protocol.evaluator.plugin);
  validate(
    evaluator.configSchema,
    protocol.evaluator.config,
    'evaluationProtocol.evaluator.config',
  );
  const state = {
    version: 2,
    graderResources,
    evaluator: registry.identity(protocol.evaluator.plugin),
    optionsDigest: digest({ evaluationProtocol: protocol }),
  };
  return freezeSnapshot({ ...state, digest: digest(state) });
}
