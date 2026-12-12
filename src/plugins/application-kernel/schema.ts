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
