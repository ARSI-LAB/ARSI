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

import { harnessCredentials } from './harness-credentials.js';
import { dirname, resolve } from 'node:path';
import { lstat, realpath } from 'node:fs/promises';
import {
  resolveSolverRuntime,
  resolveSolverRuntimeFile,
  resolveRuntimeProject,
  solverResourceRoles,
  normalizeCapabilities,
  resolveSolverResources,
} from 'arsi-evaluator';
import { checkHarnessInventory } from '../harness-inventory.js';
import type { JsonObject } from '../../../contracts/json.js';
import { digest, object, string } from '../../../shared/json.js';
import { readYaml } from '../../../shared/yaml.js';
import { fixedResources } from './harness-config.js';

// Remember the user's selector before local discovery or path normalization.
export function programSelector(
  name: string,
  runtime: JsonObject,
  base: string,
): string {
  return digest({
    name,
    path: runtime.path ? resolve(base, string(runtime.path)) : null,
    source:
      runtime.source ??
      (name === 'jiuwenswarm' && !runtime.path && !runtime.version
        ? 'local'
        : null),
  });
}

export interface ProgramSelection {
  previous?: JsonObject;
  selector?: string;
}

/** Resolve local inputs for both Recipe forms. Moving releases stay offline until lock. */
export async function selectRuntime(
  template: JsonObject,
  name: string,
  config: JsonObject,
  signal?: AbortSignal,
) {
  const runtime = object(
    config.runtime ??
      (name === 'jiuwenswarm' ? { source: 'local' } : { version: 'latest' }),
  );
  const repositoryCommit = await resolveRuntimeProject(runtime);
  if (name === 'dify') {
    if (config.runtime !== undefined) throw new Error('Dify uses a workflow');
  } else config.runtime = runtime;
  if (name === 'custom' && !runtime.path)
    throw new Error('custom requires runtime.path');
  if (
    [runtime.path, runtime.version, runtime.source].filter(
      (v) => v !== undefined,
    ).length !== 1
  )
    throw new Error('Select one runtime version, path or source');
  if (runtime.source !== undefined) {
    if (runtime.source !== 'local')
      throw new Error('Expected runtime.source: local');
    const environment =
      typeof template.environment === 'string'
        ? template.environment
        : object(template.environment ?? {}).name;
    const local = await resolveSolverRuntime(name, 'local', {
      environment: string(environment ?? 'local'),
      ...(signal ? { signal } : {}),
    });
    if (!('path' in local)) throw new Error('Missing local runtime path');
    delete runtime.source;
    runtime.path = local.path;
  }
  return { runtime, repositoryCommit };
}

/** Lock paths relative to the input document before the Application captures its own roots. */
export async function readHarnessTemplate(
  reference: unknown,
  sourcePath: string,
  selection?: ProgramSelection,
): Promise<{
  template: JsonObject;
  benchmark: JsonObject;
  runtime: JsonObject;
  runtimeFile: string | undefined;
  explicitResources: boolean;
  fromList: boolean;
  project: boolean;
  path: string | undefined;
  resolved: Awaited<ReturnType<typeof resolveSolverResources>> | undefined;
  role: ReturnType<typeof solverResourceRoles>[number] | undefined;
  name: string;
  run: JsonObject;
  repositoryCommit: string | undefined;
  config: JsonObject;
}> {
  const file =
    typeof reference === 'string'
      ? resolve(dirname(sourcePath), reference)
      : sourcePath;
  const base = dirname(file);
  function templatePath(value: unknown): string {
    const path = string(value);
    return path.includes('${') ? path : resolve(base, path);
  }
  const template =
    typeof reference === 'string'
      ? await readYaml(file)
      : object(reference, 'evaluation');
  harnessCredentials(template);
  if (template.output !== undefined) delete object(template.output).directory;
  const evaluation = object(template.evaluation, 'evaluation');
  const solver: JsonObject =
    typeof evaluation.solver === 'string'
      ? { name: evaluation.solver }
      : object(evaluation.solver, 'evaluation.solver');
  evaluation.solver = solver;
  const config = object(solver.config ?? {});
  solver.config = config;
  const name = string(solver.name);
  normalizeCapabilities(name, config);
  const role = solverResourceRoles(name).find(
    (entry) => entry.role === 'skill',
  );
  const explicitResources = config.resources !== undefined;
  const requested = object(config.runtime ?? {});
  // A package found from PATH or an SDK entry file remains a fixed program.
  let project = !!(requested.path || requested.repository);
  const selector = programSelector(name, requested, base);
  if (selection) selection.selector = selector;
  const saved = selection?.previous;
  if (saved) {
    if (
      saved.selector !== selector ||
      requested.version ||
      requested.repository
    )
      throw new Error(
        'Fixed executable selection changed since the original run',
      );
    project = false;
    delete requested.source;
    requested.path = string(saved.path);
    config.runtime = requested;
  }
  const { runtime, repositoryCommit } = await selectRuntime(
    template,
    name,
    config,
  );
  let runtimeFile: string | undefined;
  if (runtime.path !== undefined) {
    const selected = resolve(base, string(runtime.path));
    const info = await lstat(selected);
    if (info.isSymbolicLink())
      throw new Error(
        'Specify the real runtime path instead of a symbolic link',
      );
    runtime.path = await realpath(selected);
    if (info.isFile()) {
      project = false;
      if (runtime.entry || runtime.build)
        throw new Error('Runtime entry and build require a directory');
      const environment =
        typeof template.environment === 'string'
          ? template.environment
          : object(template.environment ?? {}).name;
      const input = await resolveSolverRuntimeFile(
        name,
        string(runtime.path),
        string(environment ?? 'local'),
      );
      runtime.path = input.path;
      if (input.kind === 'file') runtimeFile = input.path;
    } else if (!info.isDirectory())
      throw new Error('Expected a runtime directory or regular file');
  }
  const { resolved, path, fromList } = await resolveHarnessResources(
    name,
    config,
    base,
  );
  const benchmark =
    typeof template.benchmark === 'string'
      ? ({ name: template.benchmark } as JsonObject)
      : object(template.benchmark);
  template.benchmark = benchmark;
  const options = object(benchmark.config ?? {});
  if (options.localPath !== undefined)
    options.localPath = templatePath(options.localPath);
  const source =
    typeof options.source === 'string' ? {} : object(options.source ?? {});
  if (source.kind === 'local') source.path = templatePath(source.path);
  const deployment = object(template.deployment ?? {});
  if (deployment.caFile !== undefined)
    deployment.caFile = templatePath(deployment.caFile);
  const run = object(template.run ?? {});
  return {
    template,
    benchmark,
    runtime,
    runtimeFile,
    project,
    explicitResources,
    fromList,
    path,
    resolved,
    role,
    name,
    run,
    repositoryCommit,
    config,
  };
}

export async function resolveHarnessResources(
  name: string,
  config: JsonObject,
  base: string,
): Promise<{
  resolved: Awaited<ReturnType<typeof resolveSolverResources>> | undefined;
  path: string | undefined;
  fromList: boolean;
}> {
  harnessCredentials(config);
  if (config.agentMcpServers !== undefined)
    throw new Error(
      'Declare MCP servers under solver.config.resources.mcpServers',
    );
  const files = object(config.resources ?? {});
  const retained: JsonObject =
    name === 'simpleagent' ? fixedResources(files) : {};
  // SimpleAgent supports settings alongside a resource root. List resolution
  // and MCP validation still belong to the Evaluator SDK.
  const selected = { ...files };
  for (const key of Object.keys(retained)) delete selected[key];
  if (name === 'simpleagent' && retained.settings !== undefined) {
    selected.settings = object(retained.settings, 'resources.settings');
    delete retained.settings;
  }
  // Only explicit template inputs reach SDK checkout. Candidate evaluation
  // below the binding uses the captured file tree, never the original URLs.
  for (const [role, items] of Object.entries(selected)) {
    if (
      role === 'mcpServers' ||
      role === 'activation' ||
      (role === 'settings' && name === 'simpleagent')
    )
      continue;
    for (const source of Array.isArray(items) ? items : [items]) {
      if (
        role !== 'path' &&
        source &&
        typeof source === 'object' &&
        !Array.isArray(source) &&
        typeof source.git === 'string'
      )
        continue;
      if (
        typeof source !== 'string' ||
        /^(?:[a-z]+:\/\/|git@|[\\/]{2})/iu.test(source)
      )
        throw new Error(
          'RSI requires local resource paths or explicit Git references for ' +
            role,
        );
    }
  }
  const resolved = Object.keys(selected).length
    ? await resolveSolverResources(
        name,
        selected,
        base,
        config,
        undefined,
        undefined,
        checkHarnessInventory,
      )
    : undefined;
  const path = resolved?.inventoryPath ?? resolved?.path;
  if (resolved?.servers) retained.mcpServers = resolved.servers;
  if (Object.keys(retained).length) config.resources = retained;
  else delete config.resources;
  return { resolved, path, fromList: files.path === undefined };
}
