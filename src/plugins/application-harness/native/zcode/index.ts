import type { Installation } from '../adapter.js';
export const profile: Installation = {
  home: '.zcode',
  cli: 'zcode',
  registries: { 'cli/config.json': { plugins: 'nestedFlags' } },
  register: (url) => ({ type: 'http', url }),
  directories: { skills: 'skills', plugins: 'plugins' },
  files: {
    agents: 'agents',
    servers: { path: '.mcp.json', table: 'mcpServers' },
  },
};
