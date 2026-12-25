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

import type { JsonSchema } from '../../contracts/index.js';
import {
  fileConfigProperties,
  type FileApplicationConfig,
} from '../shared/file-application/files.js';

import {
  kernelFormatSchema,
  type KernelFormat,
} from '../shared/kernel-execution.js';

export type KernelApplicationConfig = FileApplicationConfig & {
  entryFile: string;
  format: KernelFormat;
};

export const configSchema: JsonSchema = {
  type: 'object',
  properties: {
    ...fileConfigProperties,
    format: kernelFormatSchema,
    entryFile: { type: 'string', minLength: 1 },
  },
  required: ['target', 'baseline', 'format', 'entryFile'],
  additionalProperties: false,
};
