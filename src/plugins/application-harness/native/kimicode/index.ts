import { cache } from './cache.js';

import type { Installation } from '../adapter.js';
export const profile: Installation = {
  cache,
  registeredOnly: ['plugins'],
  home: '.kimi',
  env: 'KIMI_SHARE_DIR',
  cli: 'kimi',
  registries: {
    'plugins/installed.json': { plugins: 'index' },
    'mcp.json': { servers: 'mcpServers' },
  },
  register: (url) => ({ transport: 'http', url }),
  disabledServer: true,
  directories: { skills: 'skills', plugins: 'plugins' },
  files: {
    agents: 'agents',
    servers: { path: 'mcp.json', table: 'mcpServers' },
  },
};
