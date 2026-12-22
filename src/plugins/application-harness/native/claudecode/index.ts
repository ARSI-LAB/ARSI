import { cache } from './cache.js';

import type { Installation } from '../adapter.js';
export const profile: Installation = {
  cache,
  registeredOnly: ['plugins'],
  home: '.claude',
  env: 'CLAUDE_CONFIG_DIR',
  cli: 'claude',
  registries: { 'settings.json': { plugins: 'flags' } },
  register: (url) => ({ type: 'http', url }),
  directories: { skills: 'skills', plugins: 'plugins' },
  files: {
    agents: 'agents',
    settings: {
      path: 'settings.json',
      keys: [
        'language',
        'outputStyle',
        'alwaysThinkingEnabled',
        'effortLevel',
        'spinnerTipsEnabled',
        'includeCoAuthoredBy',
      ],
    },
    servers: { path: '.mcp.json', table: 'mcpServers' },
  },
};
