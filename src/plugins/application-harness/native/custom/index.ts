import type { Installation } from '../adapter.js';
export const profile: Installation = {
  register: (url) => ({ url }),
  directories: { skills: 'skills', plugins: 'plugins' },
  files: {
    agents: 'agents',
    servers: { path: 'mcp.json', table: 'mcpServers' },
    settings: {
      path: 'config.json',
      keys: ['reviewMode', 'language', 'maxTurns', 'verbosity'],
    },
  },
};
