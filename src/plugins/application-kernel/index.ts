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

import type { ApplicationDefinition } from '../../contracts/index.js';
import {
  disposeFileApplication,
  fileApplicationActions,
  type FileApplication,
} from '../shared/file-application/files.js';
import { configSchema, type KernelApplicationConfig } from './schema.js';
import { createApplicationKernel } from './service.js';

export { createApplicationKernel } from './service.js';
export type { KernelFormat } from '../shared/kernel-execution.js';
export type { KernelApplicationConfig } from './schema.js';

export const kernelApplicationDefinition = {
  id: 'application.kernel',
  description:
    'Validate Triton-Ascend or Ascend C source edits and provide kernel-source instances for operator evaluation.',
  configSchema,
  create: createApplicationKernel,
  actions: fileApplicationActions,
  dispose: disposeFileApplication,
} satisfies ApplicationDefinition<KernelApplicationConfig, FileApplication>;
