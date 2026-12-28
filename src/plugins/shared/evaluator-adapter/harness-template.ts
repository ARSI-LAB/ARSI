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
import { inspectRuntime, type RuntimeSelection } from './runtime-sdk.js';
import {
  solverResourceRoles,
  normalizeCapabilities,
  resolveSolverResources,
} from 'arsi-evaluator';
import { checkHarnessInventory } from '../harness-inventory.js';
import type { JsonObject } from '../../../contracts/json.js';
import { object, string } from '../../../shared/json.js';
import { readYaml } from '../../../shared/yaml.js';
import { fixedResources } from './harness-config.js';

/** Lock paths relative to the input document before the Application captures its own roots. */
export async function readHarnessTemplate(
  reference: unknown,
  sourcePath: string,
  selection?: RuntimeSelection,
): Promise<{
  template: JsonObject;
  benchmark: JsonObject;
  runtime: JsonObject;
  explicitResources: boolean;
  fromList: boolean;
  sourceDirectory: string | undefined;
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
  const {
    config: runtime,
    repositoryCommit,
    source: project,
  } = await inspectRuntime(template, name, config, base, selection);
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
    sourceDirectory: project?.directory,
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
) {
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
