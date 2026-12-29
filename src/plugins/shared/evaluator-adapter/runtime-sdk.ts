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

import { inspectHarnessRuntime, resolveRuntimeProject } from 'arsi-evaluator';
import type { JsonObject } from '../../../contracts/json.js';
import { object, string } from '../../../shared/json.js';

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
  const runtime = object(config.runtime ?? {});
  const repositoryCommit = await resolveRuntimeProject(runtime);
  const inspected = await inspectHarnessRuntime({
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
