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

import { object } from '../../shared/json.js';
import type { JsonObject } from '../../contracts/json.js';
import { candidateResourceDigest } from './resources.js';
import { parseFileTree, type RuntimeContext } from '../../contracts/index.js';
import type { HarnessConfig } from './schema.js';
import {
  DIRECTORY_RESOURCE_CONTRACT,
  type DirectoryResourceContract,
} from './directory-contract.js';

import { checkSourceTree, projectResources } from '../shared/harness-source.js';
export { checkSourceTree } from '../shared/harness-source.js';
export async function projectBaseline(
  config: HarnessConfig,
  services: RuntimeContext,
) {
  const baseline = config.baseline;
  if (!baseline) throw new Error('Project requires source');
  if ('artifactRef' in baseline) {
    if (config.resources)
      throw new Error('Project artifact already owns its resources');
    return baseline;
  }
  const capture = async (directory: string, prefix: string) => {
    const ref = await services.artifacts.capture(directory);
    return parseFileTree(await services.artifacts.readJson(ref)).files.map(
      (file) => ({ ...file, path: prefix + '/' + file.path }),
    );
  };
  if (config.resources)
    await candidateResourceDigest(
      config.resources,
      config.harness,
      services.signal,
    );
  await checkSourceTree(baseline.directory, services.signal);
  const files = [
    ...(config.resources ? await capture(config.resources, 'resources') : []),
    ...(await capture(baseline.directory, 'source')),
  ];
  return {
    artifactRef: await services.artifacts.putJson({ kind: 'file-tree', files }),
  };
}

export async function verifyProject(
  directory: string,
  signal: AbortSignal,
  harness?: string,
) {
  const resources = await projectResources(directory, signal);
  return {
    root: 'project',
    resourceDigest: resources
      ? await candidateResourceDigest(resources, harness, signal)
      : null,
  };
}

// Validate inactive attachments as well as active resources before the manager
// can snapshot either input. A project keeps source and resource roots separate.
export async function validateHarnessInputs(
  app: JsonObject,
  solver?: string,
  signal?: AbortSignal,
) {
  const baseline = object(app.baseline ?? {}).directory;
  const resources =
    app.root === 'project'
      ? app.resources
      : app.root === 'source'
        ? undefined
        : baseline;
  if (typeof resources === 'string') {
    await checkSourceTree(resources, signal);
    const resourceContract: DirectoryResourceContract | undefined =
      app.resourceContract === DIRECTORY_RESOURCE_CONTRACT
        ? DIRECTORY_RESOURCE_CONTRACT
        : undefined;
    await candidateResourceDigest(
      resources,
      solver ?? (typeof app.harness === 'string' ? app.harness : undefined),
      signal,
      resourceContract,
    );
  }
  if (
    (app.root === 'project' || app.root === 'source') &&
    typeof baseline === 'string'
  )
    await checkSourceTree(baseline, signal);
}
