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
import { solverCapabilities } from 'arsi-evaluator';
import { join } from 'node:path';
import type { JsonObject } from '../../../contracts/index.js';
import { object, string } from '../../../shared/json.js';
import {
  parseEvaluatorConfig,
  type SdkEvaluatorConfig,
} from './configuration.js';
import { plain } from './data.js';

/** The SDK assembles file lists into a complete tree. These settings stay
 * in the template because they are independent of the selected files. */
export function fixedResources(declaration: JsonObject): JsonObject {
  const retained: JsonObject = {};
  for (const key of ['settings', 'webSearchTools', 'webFetchTools'])
    if (declaration[key] !== undefined) retained[key] = declaration[key];
  return retained;
}

export function assertHarness(name: unknown, harness: unknown): void {
  if (
    harness &&
    name !== harness &&
    solverCapabilities(string(name)).resourceTree !== harness
  )
    throw new Error('Candidate resources belong to another Harness');
}

export function prepareEvaluationConfig(
  rawConfig: unknown,
  {
    taskIds,
    execution,
    directory,
    baselineResources,
  }: {
    baselineResources?: string;
    taskIds: string[];
    execution: JsonObject;
    directory: string;
  },
): SdkEvaluatorConfig {
  const config = object(rawConfig, 'evaluator config');
  const prepared = object(structuredClone(config));
  harnessCredentials(prepared);

  if (plain(prepared.output).directory !== undefined)
    throw new Error('output.directory is owned by RSI');
  const evaluation = object(prepared.evaluation, 'evaluation');
  const solver =
    typeof evaluation.solver === 'string'
      ? { name: evaluation.solver }
      : object(evaluation.solver, 'evaluation.solver');
  assertHarness(solver.name, execution.harness);
  const options = plain(solver.config);
  const workspace = string(execution.directory, 'Harness directory');
  const project = execution.root === 'project';
  const declared = plain(options.resources);
  if (options.agentMcpServers !== undefined)
    throw new Error(
      'Declare MCP servers under solver.config.resources.mcpServers',
    );
  const retained = fixedResources(declared);
  if (declared.mcpServers !== undefined)
    retained.mcpServers = declared.mcpServers;
  for (const key of Object.keys(declared))
    if (!(key in retained) && key !== 'path')
      throw new Error('Unresolved Harness resource selector: ' + key);
  if (execution.root === 'source' && declared.path)
    retained.path = declared.path;

  // Candidate resources are complete. Never overlay previously loaded files.
  delete options.resources;
  if (execution.root === 'source' || project) {
    const runtime = plain(options.runtime);
    delete runtime.version;
    delete runtime.source;
    delete runtime.repository;
    options.runtime = {
      ...runtime,
      path: project ? join(workspace, 'source') : workspace,
    };
  }
  if (baselineResources) retained.path = baselineResources;
  else if (execution.resourceDigest)
    retained.path = execution.activeResources
      ? string(execution.activeResources)
      : project
        ? join(workspace, 'resources')
        : workspace;
  if (Object.keys(retained).length) options.resources = retained;
  evaluation.solver = { ...solver, config: options };
  const run = plain(prepared.run);
  if (taskIds.length) {
    delete run.sampling;
    delete run.offset;
    delete run.maxUnits;
    run.unitIds = taskIds;
  }
  prepared.run = run;
  prepared.output = {
    ...plain(prepared.output),
    directory: join(directory, 'sdk'),
  };
  return parseEvaluatorConfig(prepared);
}

export function uninstalledControls(config: JsonObject) {
  const controls = [
    'tools',
    'mcp',
    'skills',
    'subagent',
    'shellTool',
    'webSearch',
    'webFetch',
  ].filter((key) => config[key] !== undefined && config[key] !== 'default');
  return controls;
}
