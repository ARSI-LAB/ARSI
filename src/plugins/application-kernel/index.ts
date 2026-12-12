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
  configSchema,
  create: createApplicationKernel,
  actions: fileApplicationActions,
  dispose: disposeFileApplication,
} satisfies ApplicationDefinition<KernelApplicationConfig, FileApplication>;
