import { solverNames, solverCapabilities } from 'arsi-evaluator';
import type { JsonObject, JsonSchema } from '../../contracts/index.js';
import {
  fileConfigProperties,
  type FileApplicationConfig,
} from '../shared/file-application/files.js';
export type HarnessConfig = Pick<FileApplicationConfig, 'target'> & {
  baseline?: FileApplicationConfig['baseline'];
  root?: 'resources' | 'source' | 'project';
  resources?: string;
  harness?: string;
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
