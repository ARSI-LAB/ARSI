import { solverCapabilities } from 'arsi-evaluator';
import { join } from 'node:path';
import type { JsonObject } from '../../../contracts/index.js';
import { object, string } from '../../../shared/json.js';
import {
  parseEvaluatorConfig,
  type SdkEvaluatorConfig,
} from './configuration.js';
import { plain } from './data.js';

const reference = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/u;

/** Template credentials must remain references even before the experiment definition is saved. */
export function checkSecrets(value: unknown): void {
  if (!value || typeof value !== 'object') return;
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string') {
      if (
        /^(?:api[_-]?key|hfToken|(?:access[_-]?)?token|password|(?:client[_-]?)?secret|authorization)$/iu.test(
          key,
        ) &&
        !reference.test(entry)
      )
        throw new Error(key + ' must be an environment reference');
      if (
        /^https?:\/\/[^/\s]*@|[?&](?:api[_-]?key|token|password|access_token)=/iu.test(
          entry,
        )
      )
        throw new Error('Use a credential-free URL in evaluation settings');
    } else checkSecrets(entry);
  }
}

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
  checkSecrets(prepared);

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
