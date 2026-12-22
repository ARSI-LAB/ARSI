import { cache } from '../claudecode/cache.js';

import type { Installation } from '../adapter.js';
export const profile: Installation = {
  cache,
  registeredOnly: ['plugins'],
  home: '.codebuddy',
  cli: 'codebuddy',
  registries: { 'settings.json': { plugins: 'flags' } },
  register: (url) => ({ type: 'http', url }),
  directories: { skills: 'skills', plugins: 'plugins' },
  files: {
    agents: 'agents',
    servers: { path: 'mcp.json', table: 'mcpServers' },
  },
};
