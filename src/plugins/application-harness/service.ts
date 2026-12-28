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

import { editsSource } from './source-scope.js';
import { parseFileTree } from '../../contracts/index.js';
import { resourceChanges } from './provenance.js';
import { verifyActivation } from './activation.js';
import { join } from 'node:path';
import { activeDirectory, candidateResourceDigest } from './resources.js';
import { verifyFields } from './fields.js';
import { checkSourceTree, projectBaseline, verifyProject } from './project.js';
import { fileApplicationDoctorRules } from '../shared/file-application/doctor.js';
import { readdir } from 'node:fs/promises';
import type { JsonObject, RuntimeContext } from '../../contracts/index.js';
import { OperationRejectedError } from '../../contracts/index.js';
import {
  createFileApplication,
  type FileApplication,
} from '../shared/file-application/files.js';
import type { HarnessConfig } from './schema.js';
export async function createHarness(
  config: HarnessConfig,
  services: RuntimeContext<HarnessConfig>,
): Promise<FileApplication> {
  const root = config.root ?? 'resources';
  if (config.resourceContract && config.harness)
    throw new Error('Choose resourceContract or harness, not both');
  if (config.resourceContract && root !== 'resources')
    throw new Error('Directory resourceContract requires root=resources');
  if (root === 'source' && !config.baseline)
    throw new Error('Source optimization requires a baseline');
  if (root !== 'project' && config.resources)
    throw new Error('Separate resources require project');
  const baseline =
    root === 'project'
      ? await projectBaseline(config, services)
      : (config.baseline ?? {
          artifactRef: await services.artifacts.putJson({
            kind: 'file-tree',
            files: [],
          }),
        });
  const prepared = { target: config.target, baseline };
  const app = await createFileApplication(prepared, services, {
    capability: 'harness',
    checkBaseline: true,
    async beforeCapture(directory, context) {
      if (root === 'source') await checkSourceTree(directory, context.signal);
      if (root === 'resources')
        await candidateResourceDigest(
          directory,
          config.harness,
          context.signal,
          config.resourceContract,
        );
    },
    validateChanges(changes, after) {
      if (root !== 'source')
        verifyActivation(
          changes,
          config.resourceOperations,
          root === 'project',
          after,
          config.harness,
        );
      verifyFields(
        config.fieldScope,
        changes,
        config.registrationRemovals,
        after,
        root === 'project',
        config.harness,
      );
    },
    async verify(directory, context): Promise<JsonObject> {
      context.signal.throwIfAborted();
      if (root === 'source') {
        await checkSourceTree(directory, context.signal);
        return { root };
      }
      if (root === 'project')
        return verifyProject(directory, context.signal, config.harness);
      if (!(await readdir(directory)).length)
        return { root, resourceDigest: null };
      try {
        const digest = await candidateResourceDigest(
          directory,
          config.harness,
          context.signal,
          config.resourceContract,
        );
        return { root, resourceDigest: digest };
      } catch (error) {
        context.signal.throwIfAborted();
        throw new OperationRejectedError(
          error instanceof Error ? error.message : String(error),
          { cause: error },
        );
      }
    },
    async acquire(_directory, identity, _id, context, artifactRef) {
      const details: JsonObject = {};
      if (config.harness && identity.resourceDigest) {
        const dir =
          root === 'project' ? join(_directory, 'resources') : _directory;
        const path = await activeDirectory(dir, config.harness, context.signal);
        if (path && path !== dir) details.activeResources = path;
      }
      if (config.resourceOperations || config.authoredResources) {
        if (!artifactRef) throw new Error('Missing candidate artifact');
        const { initialCandidateRef } = await context.applicationMetadata();
        if (typeof initialCandidateRef !== 'string')
          throw new Error('Missing baseline identity');
        const origin = await context.readCandidate(initialCandidateRef);
        const read = async (ref: string) =>
          parseFileTree(await context.artifacts.readJson(ref)).files;
        details.resourceChanges =
          artifactRef === origin.artifactRef
            ? []
            : resourceChanges(
                await read(origin.artifactRef),
                await read(artifactRef),
                root === 'project',
                config.authoredResources === true,
              );
      }
      return {
        ...details,
        kind: 'harness',
        ...(config.harness ? { harness: config.harness } : {}),
        ...(config.resourceContract
          ? { resourceContract: config.resourceContract }
          : {}),
        ...identity,
        editSource,
      };
    },
    async release() {},
    async dispose() {},
  });
  const editSource =
    root === 'project'
      ? editsSource(app.target.entries, config.editSource)
      : root === 'source';
  services.event?.on('rsi/doctor', (ctx) =>
    fileApplicationDoctorRules(ctx, app, {
      prepared,
      capability: 'harness',
      verification: 'verify-harness',
    }),
  );
  return app;
}
