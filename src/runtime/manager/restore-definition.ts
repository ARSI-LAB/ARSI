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
import type { ArtifactStore, JsonObject } from '../../contracts/index.js';
import {
  recipeDeclarationSchema,
  strategyPermissionsSchema,
  type StrategyPermissionsDeclaration,
} from '../../contracts/recipe.js';
import { digest, object, string, strings } from '../../shared/json.js';
import { parseConfig, validate } from '../../shared/schema.js';
import { lockHarnessRuntime } from '../../plugins/shared/evaluator-adapter/harness-runtime.js';
import { lockedEvolution } from '../evolution/schema.js';
import { assertServiceAuthority } from '../evolution/strategy-services.js';
import { Recipe, recipeRequest } from '../loaders/recipe.js';
import { shorthandIdentity } from '../loaders/greedy-recipe.js';
import { loadStrategyDirectory } from '../loaders/strategy-directory.js';
import {
  resolveStrategyConfig,
  sealStrategy,
} from '../loaders/strategy-config.js';
import type { StrategySnapshot } from '../policy/strategy-head.js';
import type { Registry } from '../registry/index.js';
import { readLockedStrategy, restoreResources } from './definition-lock.js';

/** A supplied Recipe can amend the budget, but never rebuilds or overrides a saved Strategy. */
function resumeBudget(locked: JsonObject, proposed?: JsonObject) {
  const initial = object(locked.recipe);
  if (!proposed) return object(initial.budget);
  const request = recipeRequest(proposed);
  if (!shorthandIdentity(proposed))
    validate(recipeDeclarationSchema, proposed, 'recipe');
  if (locked.request !== request && recipeRequest(initial) !== request) {
    if (digest(initial.delivery ?? null) !== digest(proposed.delivery ?? null))
      throw new Error(
        'Retry cannot change the locked Recipe delivery requirement',
      );
    const policy = object(proposed.policy ?? {});
    const selected = object(initial.policy).id;
    if (policy.id && policy.id !== selected)
      throw new Error(
        'recipe.policy.id: registered ' +
          String(policy.id) +
          ' selects Policy ' +
          String(selected),
      );
    throw new Error(
      'Resume cannot change bindings, Strategy or the locked experiment definition. Supply only budget changes or explicitly replace the Strategy.',
    );
  }
  return object(proposed.budget ?? {});
}

/** Without a retry, inspect the sealed definition without starting a Harness or recording an attempt. */
export async function restoreDefinition(
  locked: JsonObject,
  active: StrategySnapshot | undefined,
  proposed: JsonObject | undefined,
  registry: Registry,
  artifacts: ArtifactStore,
  runtimeDirectory: string,
  resources: string,
  retry: JsonObject | undefined,
  signal: AbortSignal,
): Promise<{ recipe: Recipe; definition: JsonObject }> {
  const budget = resumeBudget(locked, proposed);
  const initial = object(locked.recipe);
  const source = await readLockedStrategy(locked, artifacts, active);
  if (!source?.manifest.plugins)
    throw new Error(
      'Legacy experiments without a sealed Strategy configuration are read-only',
    );
  const isInitial =
    source.manifest.revision === object(locked.strategyOrigin).revision;
  const trust = object(initial.policyExecution ?? {}).trust;
  if ((!isInitial || locked.reflection) && trust !== 'strategy')
    throw new Error('Missing locked Strategy trust');
  const permissions = parseConfig<StrategyPermissionsDeclaration>(
    strategyPermissionsSchema,
    initial.permissions ?? {},
    'permissions',
  );
  const evolution = lockedEvolution(locked);
  for (const module of [evolution.memory, evolution.reflection]) {
    if (
      module &&
      registry.identity(module.plugin) !== object(locked.plugins)[module.plugin]
    )
      throw new Error(
        'Locked runtime evolution implementation changed: ' + module.plugin,
      );
  }
  for (const [id, hash] of Object.entries(object(locked.plugins))) {
    if (!id.startsWith('local.') && registry.identity(id) !== hash)
      throw new Error('Locked plugin implementation changed: ' + id);
  }
  await restoreResources(locked, artifacts, resources);
  const sourcePath = string(locked.recipeSourcePath);
  // The SDK owns verification and restoration of its opaque program lock.
  let runtimeLock: JsonObject | undefined;
  if (retry && (locked.runtimeLock || locked.program)) {
    runtimeLock = await lockHarnessRuntime(
      structuredClone(initial),
      join(resources, string(retry.ref)),
      locked,
      signal,
      dirname(sourcePath),
      locked.requestedRuntime ? object(locked.requestedRuntime) : undefined,
    );
    if (!runtimeLock)
      throw new Error('Missing Harness binding for locked runtime');
  }
  signal.throwIfAborted();
  const loaded = await loadStrategyDirectory('.', registry, {
    trust: 'strategy',
    runtimeDirectory,
    permissions,
    locked: source,
    application: object(initial.application),
    signal,
  });
  try {
    const { policy, registry: view } = loaded;
    const resolved = resolveStrategyConfig(policy, view, loaded.config, true);
    await sealStrategy(
      source,
      policy,
      view,
      resolved.policyConfig,
      resolved.bindings,
      false,
    );
    const bindings = Object.fromEntries(
      Object.entries(resolved.bindings).map(([key, binding]) => [
        key,
        binding.toJSON(),
      ]),
    );
    assertServiceAuthority(strings(locked.services), bindings, view);
    const effective = structuredClone(initial);
    // The SDK and system-owned resource snapshots have already been materialized for R0.
    if (!isInitial) {
      object(effective.policy).config = resolved.policyConfig;
      effective.bindings = object(bindings);
    }
    effective.budget = budget;
    const recipe = await Recipe.fromJSON(effective, registry, {
      sourcePath,
      policy,
      localRegistry: view,
      lockedStrategy: source,
      lockedGrader: locked.graderConfig
        ? object(locked.graderConfig)
        : undefined,
      ...evolution,
    });
    if (digest(locked.trust ?? null) !== digest(recipe.trust ?? null))
      throw new Error(
        'Retry cannot change the locked experiment trust boundary',
      );
    if (!retry) return { recipe, definition: locked };
    const { digest: _digest, program: _program, ...body } = locked;
    const next = {
      ...body,
      ...(runtimeLock && { runtimeLock }),
      recipe: { ...initial, budget },
      retry,
    };
    return { recipe, definition: { ...next, digest: digest(next) } };
  } catch (error) {
    await loaded.registry.dispose();
    throw error;
  }
}
