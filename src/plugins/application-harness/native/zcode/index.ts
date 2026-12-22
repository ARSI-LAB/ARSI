import type { Installation } from '../adapter.js';
export const profile: Installation = {
  home: '.zcode',
  cli: 'zcode',
  register: (url) => ({ type: 'http', url }),
  directories: { skills: 'skills', plugins: 'plugins' },
  files: {
    agents: 'agents',
    servers: { path: '.mcp.json', table: 'mcpServers' },
  },
};
