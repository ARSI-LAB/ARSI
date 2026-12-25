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
import { checkSourceTree } from '../harness-source.js';
import { checkHarnessInventory } from '../harness-inventory.js';
import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { chmod, copyFile, lstat, mkdir } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import {
  resolveSolverRuntimeFile,
  resolveSolverRuntime,
  resolveSolverResources,
} from 'arsi-evaluator';
import {
  stageBenchmark,
  writeReplay,
  stage,
  inputDigest,
} from './harness-replay.js';
import { programSelector, selectRuntime } from './harness-template.js';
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

async function digestFile(path: string, signal?: AbortSignal): Promise<string> {
  if (!(await lstat(path)).isFile())
    throw new Error('Expected a regular runtime file');
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path, { signal }))
    hash.update(bytes);
  return hash.digest('hex');
}

// Keep large binaries out of editable file trees and the JSON artifact store.
async function copyProgram(
  source: string,
  dir: string,
  signal?: AbortSignal,
  packaged = false,
): Promise<JsonObject> {
  signal?.throwIfAborted();
  const info = await lstat(source);
  if (packaged) {
    await checkSourceTree(source, signal ?? new AbortController().signal);
    const target = resolve(
      dir,
      await stage(source, dir, basename(source), signal, true),
    );
    return {
      path: target,
      package: true,
      sha256: await inputDigest(target, signal),
    };
  }
  if (!info.isFile()) throw new Error('Expected a regular runtime file');
  const target = join(dir, basename(source));
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await copyFile(source, target, constants.COPYFILE_EXCL);
  await chmod(target, info.mode & 0o777);
  return { path: target, sha256: await digestFile(target, signal) };
}

// Inspection remains offline. A retry requesting latest retains its first release.
export async function lockHarnessRuntime(
  declaration: JsonObject,
  directory: string,
  previous?: JsonObject,
  signal?: AbortSignal,
  baseDirectory = process.cwd(),
  originalSelector?: string,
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
  if (current.root !== 'resources') {
    if (previous?.program)
      throw new Error(
        'Fixed executable selection changed since the original run',
      );
    return;
  }
  if (options.runtime && object(options.runtime).repository)
    throw new Error(
      'Use a project baseline or a shorthand Recipe for a source repository',
    );
  const selector =
    originalSelector ?? programSelector(name, current.runtime, baseDirectory);
  if (previous?.program) {
    const saved = object(previous.program);
    if (
      prior?.name !== name ||
      saved.selector !== selector ||
      current.runtime.version ||
      current.runtime.repository
    )
      throw new Error(
        'Fixed executable selection changed since the original run',
      );
    const path = string(saved.path);
    if (
      (await (saved.package ? inputDigest : digestFile)(path, signal)) !==
      saved.sha256
    )
      throw new Error('Locked executable digest mismatch');
    delete current.runtime.source;
    options.runtime = { ...current.runtime, path };
    return saved;
  }
  const { runtime } = await selectRuntime(
    current.config,
    name,
    options,
    signal,
  );
  if (name === 'dify') return;
  if (runtime.path) {
    const file = resolve(baseDirectory, string(runtime.path));
    const environment = current.config.environment;
    const selected = (await lstat(file)).isFile()
      ? await resolveSolverRuntimeFile(
          name,
          file,
          typeof environment === 'string'
            ? environment
            : string(object(environment ?? {}).name ?? 'local'),
        )
      : { kind: 'package', path: file };
    const saved = await copyProgram(
      selected.path,
      join(directory, 'program'),
      signal,
      selected.kind !== 'file',
    );
    saved.selector = selector;
    runtime.path = saved.path!;
    return saved;
  }
  if (runtime.version !== 'latest') return;
  if (
    prior?.name === name &&
    prior.runtime.version &&
    prior.runtime.version !== 'latest'
  ) {
    runtime.version = prior.runtime.version;
    return;
  }
  const resolved = await resolveSolverRuntime(
    name,
    'latest',
    signal ? { signal } : {},
  );
  if (!('version' in resolved))
    throw new Error('Missing resolved release version');
  runtime.version = resolved.version;
}

export async function exportProgram(
  program: JsonObject,
  root: string,
): Promise<string> {
  const source = string(program.path);
  const saved = await copyProgram(
    source,
    join(root, 'runtime'),
    undefined,
    program.package === true,
  );
  if (saved.sha256 !== program.sha256)
    throw new Error('Locked executable digest mismatch');
  return './runtime/' + basename(source);
}

export async function exportHarnessReplay(
  binding: NonNullable<ReturnType<typeof harnessBinding>>,
  root: string,
  execution: JsonObject,
  program?: JsonObject,
  taskIds: string[] = [],
): Promise<string> {
  const { name, runtime, options, config } = binding;
  const source = execution.root === 'project' || execution.root === 'source';
  if (!source && name !== 'dify') {
    if (program)
      options.runtime = {
        ...runtime,
        path: resolve(root, await exportProgram(program, root)),
      };
    else if (!runtime.version || runtime.version === 'latest')
      throw new Error('Export requires a pinned version');
  }
  const projected = prepareEvaluationConfig(config, {
    directory: root,
    taskIds,
    execution,
  });
  return writeReplay(projected, root, { source });
}

export { exportPortableArtifact } from 'arsi-evaluator';
