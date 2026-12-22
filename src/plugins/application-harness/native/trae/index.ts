import { cache } from './cache.js';

import type { Installation } from '../adapter.js';
export const profile: Installation = {
  cache,
  registeredOnly: ['plugins'],
  home: '.trae',
  env: 'TRAE_HOME',
  cli: 'traecli',
  registries: { 'traecli.toml': { plugins: 'table', servers: 'mcp_servers' } },
  register: (url) => ({ url }),
  disabledServer: true,
  directories: { skills: 'skills', plugins: 'plugins' },
  files: {
    agents: 'agents',
    servers: { path: 'traecli.toml', table: 'mcp_servers' },
    pluginCache: 'plugins/cache/local',
  },
};
