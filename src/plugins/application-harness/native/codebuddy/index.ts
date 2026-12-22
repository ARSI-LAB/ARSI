import type { Installation } from '../adapter.js';
export const profile: Installation = {
  home: '.codebuddy',
  cli: 'codebuddy',
  register: (url) => ({ type: 'http', url }),
  directories: { skills: 'skills', plugins: 'plugins' },
  files: {
    agents: 'agents',
    servers: { path: 'mcp.json', table: 'mcpServers' },
  },
};
