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

import { dirname } from 'node:path';
import type { JsonObject } from '../../contracts/json.js';
import { object } from '../../shared/json.js';
import { harnessBinding } from '../../plugins/shared/evaluator-adapter/harness-runtime.js';
import {
  readHarnessTemplate,
  resolveHarnessResources,
} from '../../plugins/shared/evaluator-adapter/harness-template.js';
import {
  shortOptimization,
  greedyDeclaration,
  shorthandIdentity,
} from './greedy-recipe.js';
import {
  inspectRuntime,
  type RuntimeSelection,
} from '../../plugins/shared/evaluator-adapter/runtime-sdk.js';
import type { NativeInputs } from './native-inputs.js';

export type ResolvedHarness = Awaited<ReturnType<typeof readHarnessTemplate>>;

// Both syntaxes resolve original inputs exactly once. The lock later pins mutable releases.
export async function prepareHarnessRecipe(
  raw: JsonObject,
  sourcePath: string,
  selection?: RuntimeSelection,
  inputs?: NativeInputs,
): Promise<JsonObject> {
  const short = shorthandIdentity(raw);
  const binding = short ? undefined : harnessBinding(raw);
  if (!short && !binding) return raw;
  const optimization = short ? shortOptimization(raw) : undefined;
  const app = binding?.app;
  if (binding && app) {
    app.harness ??= binding.name;
    if (app.resources !== undefined) app.root ??= 'project';
    if (app.baseline !== undefined) {
      // Runtime defaults belong to the merged Policy binding. The Application already supplied the baseline.
      inputs?.rememberTarget(binding.name);
      if (
        inputs &&
        Object.keys(object(binding.options.resources ?? {})).length
      ) {
        const base = dirname(sourcePath);
        const resources = await resolveHarnessResources(
          binding.name,
          binding.options,
          base,
        );
        await assembleDeclaredResources(binding, base, inputs, resources);
      }
      return raw;
    }
  }
  const resolved = await readHarnessTemplate(
    binding?.config ?? raw.evaluation,
    sourcePath,
    selection,
  );
  const { name, sourceDirectory, explicitResources, runtime, config, role } =
    resolved;
  const discover =
    !sourceDirectory &&
    !explicitResources &&
    optimization?.discovery !== false &&
    (app?.root ?? 'resources') === 'resources';
  if (!discover) inputs?.rememberTarget(name);
  const separate = app?.root === 'source' || app?.resources !== undefined;
  if (separate && !sourceDirectory)
    throw new Error('Provide a source baseline or a runtime project directory');
  const target = {
    name,
    path: separate
      ? undefined
      : (resolved.path ??
        (discover ? await inputs?.baseline(name, runtime.version) : undefined)),
    sourceDirectory,
    sourceCommit: resolved.repositoryCommit,
    resourceCommits: resolved.resolved?.commits,
    skill: config.skills === 'disabled' ? undefined : role,
  };
  const { planHarnessTarget, bindHarnessInputs } = await import(
    '../builtins.js'
  );
  if (optimization)
    return greedyDeclaration(
      raw,
      optimization,
      resolved,
      await planHarnessTarget(optimization, target),
    );
  await bindHarnessInputs(object(app), target, separate ? false : undefined);
  if (separate && binding)
    await assembleDeclaredResources(
      binding,
      dirname(sourcePath),
      inputs,
      resolved,
    );
  return raw;
}

// A dry declaration has no workspace. Only a Doctor probe or a run owns staging.
async function assembleDeclaredResources(
  binding: NonNullable<ReturnType<typeof harnessBinding>>,
  base: string,
  inputs: NativeInputs | undefined,
  {
    resolved,
    path,
    fromList,
  }: Awaited<ReturnType<typeof resolveHarnessResources>>,
) {
  const { app, name, options } = binding;
  if (resolved?.commits && Object.keys(resolved.commits).length)
    app.resourceCommits = {
      ...object(app.resourceCommits ?? {}),
      ...resolved.commits,
    };
  if (!path) return;
  if (app.root === 'source') {
    if (resolved?.path)
      options.resources = {
        ...object(options.resources ?? {}),
        path: resolved.path,
      };
    return;
  }
  if (!inputs) return;
  const { mergeBaseline } = await import('../builtins.js');
  await mergeBaseline({
    app,
    name,
    options,
    base,
    extra: path,
    work: await inputs.workspace(),
    fromList,
    artifacts: inputs.artifacts,
  });
}

// Inspect the effective binding once Policy defaults, Recipe overrides and path origins are known.
export async function inspectHarnessBinding(
  application: JsonObject,
  evaluator: JsonObject,
  directory: string,
  selection: RuntimeSelection,
) {
  const binding = harnessBinding({ application, bindings: { evaluator } });
  if (!binding) return;
  await inspectRuntime(
    binding.config,
    binding.name,
    binding.options,
    directory,
    selection,
    binding.root === 'source' || binding.root === 'project',
  );
  binding.solver.config = binding.options;
  binding.evaluation.solver = binding.solver;
  return binding.config;
}
