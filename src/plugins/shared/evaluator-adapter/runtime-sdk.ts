import * as evaluator from 'arsi-evaluator';
import type { JsonObject } from '../../../contracts/json.js';
import { object, string } from '../../../shared/json.js';

// Only describe the fields ARSI consumes. The published SDK may predate these
// optional exports. Its existing non-Harness bindings must still build and load.
type Request = ReturnType<typeof runtimeRequest> & {
  candidateSource?: boolean;
};
type RuntimeApi = Pick<typeof evaluator, 'resolveRuntimeProject'> & {
  inspectHarnessRuntime?(request: Request): Promise<{
    config: JsonObject;
    requested: JsonObject;
    source?: { directory: string };
  }>;
  lockHarnessRuntime?(
    request: Request & {
      destination: string;
      previousConfig?: JsonObject;
    },
  ): Promise<JsonObject & { config: JsonObject }>;
  exportHarnessRuntime?(
    request: Request & {
      destination: string;
      sourceDirectory?: string;
    },
  ): Promise<{ runtime?: JsonObject; requirements?: string[] }>;
  bindHarnessSource?(config: JsonObject, directory: string): JsonObject;
  fixedHarnessRuntimeIdentity?(
    facts: JsonObject,
    candidateSource: boolean,
  ): JsonObject;
};

export function runtimeSdk(sdk: RuntimeApi = evaluator) {
  const {
    inspectHarnessRuntime,
    lockHarnessRuntime,
    exportHarnessRuntime,
    bindHarnessSource,
    fixedHarnessRuntimeIdentity,
  } = sdk;
  if (
    typeof inspectHarnessRuntime !== 'function' ||
    typeof lockHarnessRuntime !== 'function' ||
    typeof exportHarnessRuntime !== 'function' ||
    typeof bindHarnessSource !== 'function' ||
    typeof fixedHarnessRuntimeIdentity !== 'function'
  )
    throw new Error(
      'Harness RSI requires a newer arsi-evaluator with inspectHarnessRuntime, lockHarnessRuntime and exportHarnessRuntime. Install a compatible Evaluator build.',
    );
  return {
    inspectHarnessRuntime,
    lockHarnessRuntime,
    exportHarnessRuntime,
    bindHarnessSource,
    fixedHarnessRuntimeIdentity,
    resolveRuntimeProject: sdk.resolveRuntimeProject,
  };
}

export function runtimeRequest(
  template: JsonObject,
  name: string,
  config: JsonObject,
  directory: string,
  signal: AbortSignal = new AbortController().signal,
  previous?: JsonObject,
) {
  const target =
    typeof template.environment === 'string'
      ? { name: template.environment }
      : object(template.environment ?? {});
  const settings = object(target.config ?? {});
  if (target.platform !== undefined && settings.platform !== undefined)
    throw new Error(
      'environment.platform duplicates environment.config.platform',
    );
  const platform = target.platform ?? settings.platform;
  const benchmark =
    typeof template.benchmark === 'string'
      ? { name: template.benchmark }
      : object(template.benchmark ?? {});
  return {
    solver: { name, config },
    directory,
    ...(target.name && { environment: string(target.name) }),
    ...(benchmark.name && {
      benchmark: {
        name: string(benchmark.name),
        ...(benchmark.version && { version: string(benchmark.version) }),
        ...(benchmark.scenario && { scenario: string(benchmark.scenario) }),
      },
    }),
    ...(typeof platform === 'string' ? { platform } : {}),
    signal,
    ...(previous && { previous }),
  };
}

export function savedRuntime(definition?: JsonObject) {
  const record = definition?.runtimeLock ?? definition?.program;
  return record === undefined
    ? undefined
    : object(record, 'Harness runtime lock');
}

export interface RuntimeSelection {
  previous?: JsonObject;
  requested?: JsonObject;
}

export async function inspectRuntime(
  template: JsonObject,
  name: string,
  config: JsonObject,
  base: string,
  selection?: RuntimeSelection,
  candidateSource = false,
) {
  const sdk = runtimeSdk();
  const runtime = object(config.runtime ?? {});
  const repositoryCommit = await sdk.resolveRuntimeProject(runtime);
  const inspected = await sdk.inspectHarnessRuntime({
    ...runtimeRequest(
      template,
      name,
      config,
      base,
      undefined,
      selection?.previous,
    ),
    ...(candidateSource && { candidateSource }),
  });
  if (selection && Object.keys(inspected.requested).length)
    selection.requested = inspected.requested;
  if (Object.keys(inspected.config).length) config.runtime = inspected.config;
  else delete config.runtime;
  return { ...inspected, repositoryCommit };
}
