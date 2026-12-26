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

import { harnessEvaluator } from './harness-credentials.js';
import { checkHarnessInventory } from '../harness-inventory.js';
import { join, resolve } from 'node:path';
import {
  lockHarnessRuntime as lockRuntime,
  resolveSolverResources,
} from 'arsi-evaluator';
import { stageBenchmark, writeReplay, stage } from './harness-replay.js';
import { runtimeRequest, savedRuntime } from './runtime-sdk.js';
import { assertHarness, prepareEvaluationConfig } from './harness-config.js';
import type { JsonObject } from '../../../contracts/index.js';
import { object, string } from '../../../shared/json.js';

// A full Recipe and a shorthand Recipe use the same public evaluation binding.
// Other bindings can still export native files without an Evaluator replay.
export function harnessBinding(declaration: JsonObject) {
  const binding = harnessEvaluator(declaration);
  if (!binding) return;
  const application = object(declaration.application);
  const config = object(binding.config);
  const evaluation = object(config.evaluation, 'evaluation');
  const solver: JsonObject =
    typeof evaluation.solver === 'string'
      ? { name: evaluation.solver }
      : object(evaluation.solver, 'evaluation.solver');
  const name = string(solver.name);
  const app = object(application.config);
  assertHarness(name, app.harness);
  const root = app.root ?? 'resources';
  const options = object(solver.config ?? {});
  const runtime = object(options.runtime ?? {});
  return { name, root, app, config, evaluation, solver, options, runtime };
}

// Inspection remains offline. A retry requesting latest retains its first release.
export async function lockHarnessRuntime(
  declaration: JsonObject,
  directory: string,
  previous?: JsonObject,
  signal?: AbortSignal,
  baseDirectory = process.cwd(),
  requested?: JsonObject,
): Promise<JsonObject | undefined> {
  signal?.throwIfAborted();
  const current = harnessBinding(declaration);
  if (!current) return;
  const prior = previous?.recipe
    ? harnessBinding(object(previous.recipe))
    : undefined;
  await stageBenchmark(
    current.config,
    join(directory, 'benchmark'),
    signal,
    'lock',
    baseDirectory,
    prior?.config,
  );
  const { app, evaluation, solver, options, name } = current;
  app.harness ??= name;
  evaluation.solver = solver;
  solver.config = options;
  const resources = object(options.resources ?? {});
  if (name === 'simpleagent' && resources.settings !== undefined) {
    const project = current.root === 'project';
    const baseline = object(app.baseline ?? {});
    if (baseline.artifactRef || current.root === 'source' || resources.path)
      throw new Error(
        'Provide SimpleAgent settings in the baseline resource tree for this Recipe',
      );
    const path = project ? app.resources : baseline.directory;
    const resolved = await resolveSolverResources(
      name,
      { ...(path ? { path } : {}), settings: object(resources.settings) },
      baseDirectory,
      options,
      signal,
      undefined,
      checkHarnessInventory,
    );
    const directory = string(resolved.inventoryPath ?? resolved.path);
    if (project) app.resources = directory;
    else app.baseline = { directory };
    delete resources.settings;
    if (!Object.keys(resources).length) delete options.resources;
  }
  if (current.root === 'source' && resources.path) {
    const fixed = string(resources.path);
    await checkHarnessInventory(fixed, signal);
    resources.path = resolve(
      directory,
      await stage(fixed, directory, 'fixed-resources', signal),
    );
  }
  if (prior && (prior.name !== name || prior.root !== current.root))
    throw new Error('Runtime selection changed since the original run');
  const previousLock = savedRuntime(previous);
  const locked = await lockRuntime({
    ...runtimeRequest(
      current.config,
      name,
      requested ? { ...options, runtime: requested } : options,
      baseDirectory,
      signal,
      previousLock,
    ),
    destination: directory,
    ...(current.root !== 'resources' && { candidateSource: true }),
    ...(!previousLock && prior && { previousConfig: prior.runtime }),
  });
  if (Object.keys(locked.config).length) options.runtime = locked.config;
  else delete options.runtime;
  return locked;
}

export async function exportHarnessReplay(
  binding: NonNullable<ReturnType<typeof harnessBinding>>,
  root: string,
  execution: JsonObject,
  runtimeLock?: JsonObject,
  taskIds: string[] = [],
): Promise<string> {
  const { config } = binding;
  const source = execution.root === 'project' || execution.root === 'source';
  const projected = prepareEvaluationConfig(config, {
    directory: root,
    taskIds,
    execution,
  });
  return writeReplay(projected, root, {
    source,
    ...(runtimeLock && { runtimeLock }),
  });
}

export { exportPortableArtifact } from 'arsi-evaluator';
