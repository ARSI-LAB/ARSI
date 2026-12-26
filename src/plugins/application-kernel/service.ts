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

import { createHash } from 'node:crypto';
import { OperationRejectedError } from '../../contracts/index.js';
import type { JsonObject, RuntimeContext } from '../../contracts/index.js';
import {
  createFileApplication,
  type FileApplication,
  readInstance,
} from '../shared/file-application/files.js';
import { string } from '../../shared/json.js';
import { scanTree } from '../shared/file-application/target.js';
import type { KernelApplicationConfig } from './schema.js';
import { kernelSourcePath } from '../shared/kernel-execution.js';
import { checkKernelApplication } from './doctor.js';

export async function createApplicationKernel(
  config: KernelApplicationConfig,
  services: RuntimeContext<KernelApplicationConfig>,
): Promise<FileApplication> {
  const sourcePath = kernelSourcePath(config.entryFile);
  const operation = await createFileApplication(config, services, {
    capability: 'kernel-source',
    validateChanges(changes): void {
      for (const change of changes)
        if (change.change !== 'modify')
          throw new OperationRejectedError(
            `Kernel source inventory is fixed: ${change.change} ${change.path}`,
          );
    },
    async verify(directory, context): Promise<JsonObject> {
      context.signal.throwIfAborted();
      const tree = await scanTree(directory);
      if (!tree[sourcePath])
        throw new Error(`Kernel entry file is missing: ${sourcePath}`);
      const sourceFiles = Object.entries(tree).map(([path, file]) => {
        const bytes = Buffer.from(file.content, 'base64');
        new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        return {
          path,
          sha256: createHash('sha256').update(bytes).digest('hex'),
        };
      });
      // Evaluation imports the module and checks the callable entry point.
      context.signal.throwIfAborted();
      return { sourceFiles };
    },
    async acquire(
      directory,
      identity,
      instanceId,
      context,
    ): Promise<JsonObject> {
      context.signal.throwIfAborted();
      const instance = await readInstance(services, instanceId);
      const candidate = await context.readCandidate(
        string(instance?.candidateRef, 'instance.candidateRef'),
      );
      context.signal.throwIfAborted();
      return {
        ...identity,
        kind: 'kernel-source',
        format: config.format,
        directory,
        sourcePath,
        artifactRef: candidate.artifactRef,
        entryPoint: 'kernel_function',
      };
    },
    async release(): Promise<void> {},
    async dispose(): Promise<void> {},
  });
  services.event?.on('rsi/doctor', (request) =>
    checkKernelApplication(request, operation),
  );
  return operation;
}
