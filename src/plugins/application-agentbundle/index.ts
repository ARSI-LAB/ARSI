import type { ApplicationDefinition } from '../../contracts/index.js';
import {
  disposeFileApplication,
  fileApplicationActions,
  type FileApplication,
} from '../shared/file-application/files.js';
import { configSchema, type AgentbundleConfig } from './schema.js';
import { createApplicationAgentbundle } from './service.js';
export const agentbundleDefinition = {
  id: 'application.agentbundle',
  description:
    'Manage file-based agent bundles and isolated execution instances.',
  configSchema,
  create: createApplicationAgentbundle,
  actions: fileApplicationActions,
  dispose: disposeFileApplication,
} satisfies ApplicationDefinition<AgentbundleConfig, FileApplication>;
