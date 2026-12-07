import type { ApplicationDefinition } from '../../contracts/index.js';
import {
  disposeFileApplication,
  fileApplicationActions,
  type FileApplication,
} from '../shared/file-application/files.js';
import { configSchema, type InferenceConfig } from './schema.js';
import { createApplicationInference } from './service.js';
export const inferenceDefinition = {
  id: 'application.inference',
  description:
    'Manage inference configuration candidates and inference instances.',
  configSchema,
  create: createApplicationInference,
  actions: fileApplicationActions,
  dispose: disposeFileApplication,
} satisfies ApplicationDefinition<InferenceConfig, FileApplication>;
