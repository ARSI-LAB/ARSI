import type { ApplicationDefinition } from '../../contracts/index.js';
import {
  disposeFileApplication,
  fileApplicationActions,
  type FileApplication,
} from '../shared/file-application/files.js';
import { configSchema, type HarnessConfig } from './schema.js';
import { createHarness } from './service.js';
export const harnessDefinition: ApplicationDefinition<
  HarnessConfig,
  FileApplication
> = {
  id: 'application.harness',
  description:
    'Freeze a native resource tree or source checkout and isolate each evaluation.',
  configSchema,
  create: createHarness,
  actions: fileApplicationActions,
  dispose: disposeFileApplication,
};
