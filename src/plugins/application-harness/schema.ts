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

import { solverNames, solverCapabilities } from 'arsi-evaluator';
import type { JsonObject, JsonSchema } from '../../contracts/index.js';
import {
  fileConfigProperties,
  type FileApplicationConfig,
} from '../shared/file-application/files.js';
import {
  DIRECTORY_RESOURCE_CONTRACT,
  type DirectoryResourceContract,
} from './directory-contract.js';
export type HarnessConfig = Pick<FileApplicationConfig, 'target'> & {
  baseline?: FileApplicationConfig['baseline'];
  root?: 'resources' | 'source' | 'project';
  resources?: string;
  harness?: string;
  resourceContract?: DirectoryResourceContract;
  editSource?: boolean;
  authoredResources?: boolean;
  fieldScope?: JsonObject;
  registrationRemovals?: Record<string, string>;
  resourceOperations?: Record<string, string[]>;
  resourceCommits?: Record<string, string>;
};

export const configSchema: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...fileConfigProperties,
    root: { enum: ['resources', 'source', 'project'] },
    harness: {
      enum: solverNames.filter((name) => {
        const capabilities = solverCapabilities(name);
        return capabilities.snapshot || capabilities.resourceTree;
      }),
    },
    resourceContract: { enum: [DIRECTORY_RESOURCE_CONTRACT] },
    editSource: { type: 'boolean' },
    authoredResources: { type: 'boolean' },
    fieldScope: { type: 'object', additionalProperties: { type: 'object' } },
    registrationRemovals: {
      type: 'object',
      additionalProperties: { type: 'string' },
    },
    resourceOperations: {
      type: 'object',
      additionalProperties: {
        type: 'array',
        minItems: 1,
        uniqueItems: true,
        items: { enum: ['create', 'delete', 'modify', 'enable', 'disable'] },
      },
    },
    resourceCommits: {
      type: 'object',
      additionalProperties: { type: 'string', pattern: '^[a-f0-9]{40}$' },
    },
    resources: {
      type: 'string',
      minLength: 1,
      'x-rsi-path': 'local-directory',
    },
  },
  required: ['target'],
};
