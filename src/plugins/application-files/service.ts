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

import type { JsonObject, RuntimeContext } from '../../contracts/index.js';
import { OperationRejectedError } from '../../contracts/index.js';
import {
  createFileApplication,
  type FileApplication,
} from '../shared/file-application/files.js';
import { fileApplicationDoctorRules } from '../shared/file-application/doctor.js';
import {
  CANDIDATE_TREE_FORMAT,
  canonicalCandidateTreeDigest,
} from '../shared/candidate-tree.js';
import { checkSourceTree } from '../shared/harness-source.js';
import type { FilesApplicationConfig } from './schema.js';

export async function createApplicationFiles(
  config: FilesApplicationConfig,
  services: RuntimeContext<FilesApplicationConfig>,
): Promise<FileApplication> {
  const scope = config.scope ?? 'resources';
  const operation = await createFileApplication(config, services, {
    capability: 'candidate-tree',
    checkBaseline: true,
    async beforeCapture(directory, context) {
      if (scope === 'source') await checkSourceTree(directory, context.signal);
      await canonicalCandidateTreeDigest(directory, undefined, context.signal);
    },
    async verify(directory, context): Promise<JsonObject> {
      context.signal.throwIfAborted();
      try {
        if (scope === 'source') await checkSourceTree(directory, context.signal);
        const digest = await canonicalCandidateTreeDigest(
          directory,
          undefined,
          context.signal,
        );
        return {
          kind: 'candidate-tree',
          candidateFormat: CANDIDATE_TREE_FORMAT,
          candidateDigest: digest,
        };
      } catch (error) {
        context.signal.throwIfAborted();
        throw new OperationRejectedError(
          error instanceof Error ? error.message : String(error),
          { cause: error },
        );
      }
    },
    async acquire(_directory, identity): Promise<JsonObject> {
      return {
        ...identity,
        kind: 'candidate-tree',
        candidateFormat: CANDIDATE_TREE_FORMAT,
      };
    },
    async release() {},
    async dispose() {},
  });
  services.event?.on('rsi/doctor', (ctx) =>
    fileApplicationDoctorRules(ctx, operation, {
      verification: 'verify-candidate-tree',
      capability: 'candidate-tree',
    }),
  );
  return operation;
}
