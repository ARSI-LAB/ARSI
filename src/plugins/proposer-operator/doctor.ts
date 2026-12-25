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

import type { DoctorContext, DoctorRule } from '../../contracts/index.js';
import { missingInputError } from '../../shared/doctor-check.js';
import { parseConfig } from '../../shared/schema.js';
import { missingPath } from '../shared/doctor/checks.js';
import { prepareAgentProject } from '../shared/agent-editing/project.js';
import { loadOperatorTask } from '../shared/operator-task.js';
import type { OperatorProposerConfig } from './schema.js';
import { loadOperatorResources, readHardwareContext } from './resources.js';

export function checkOperatorProposer(context: DoctorContext): DoctorRule[] {
  context.signal.throwIfAborted();
  const config = parseConfig<OperatorProposerConfig>(
    context.binding.definition.configSchema,
    context.binding.config,
    `${context.binding.name}.config`,
  );
  async function isTaskValid(signal: AbortSignal): Promise<boolean> {
    await checkOperatorTask(config, signal);
    return true;
  }
  async function areResourcesAvailable(signal: AbortSignal): Promise<boolean> {
    await checkOperatorResources(config, signal);
    return true;
  }
  async function isHardwareContextReadable(
    signal: AbortSignal,
  ): Promise<boolean> {
    signal.throwIfAborted();
    if (config.hardwareContextFile)
      await readHardwareContext(config.hardwareContextFile);
    signal.throwIfAborted();
    return true;
  }
  return [
    {
      id: 'operator-task',
      check: isTaskValid,
      reason: 'Correct task.directory and restore the operator task files.',
    },
    {
      id: 'operator-resources',
      check: areResourcesAvailable,
      reason:
        'Restore the configured prompts and external operator knowledge inputs.',
    },
    ...(config.skills?.length
      ? [
          {
            id: 'operator-skills',
            check: async (signal: AbortSignal) => {
              await prepareAgentProject(
                context.runtime.extend({ signal }),
                'Inspect configured operator skills.',
                {},
                config.skills ?? [],
                [],
              );
              return true;
            },
            reason:
              'Restore configured skill directories, SKILL.md and their referenced files.',
          },
        ]
      : []),
    {
      id: 'hardware-context',
      check: config.hardwareContextFile ? isHardwareContextReadable : undefined,
      reason: config.hardwareContextFile
        ? `Check hardwareContextFile (${config.hardwareContextFile}) and restore a readable hardware description.`
        : 'No optional hardwareContextFile is configured.',
    },
  ];
}

async function checkOperatorTask(
  config: OperatorProposerConfig,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  try {
    await loadOperatorTask(config.task.directory);
  } catch (error) {
    const path = missingPath(error);
    if (path)
      throw missingInputError(
        { field: 'task.directory', kind: 'file', reference: path },
        error,
      );
    throw error;
  }
}

async function checkOperatorResources(
  config: OperatorProposerConfig,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  try {
    await loadOperatorResources(config);
  } catch (error) {
    const path = missingPath(error);
    if (path)
      throw missingInputError(
        {
          field: path.startsWith(config.promptsDirectory)
            ? 'promptsDirectory'
            : path === config.embedding.retrievalScript
              ? 'embedding.retrievalScript'
              : 'embedding.resourcesDirectory',
          kind: 'file',
          reference: path,
        },
        error,
      );
    throw error;
  }
}
