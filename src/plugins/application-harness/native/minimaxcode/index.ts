import type { Installation } from '../adapter.js';
export const profile: Installation = {
  home: '.minimax',
  env: 'MINIMAX_DATA_DIR',
  cli: 'mcode',
  register: (url) => ({ type: 'http', url }),
  directories: { skills: 'skills', plugins: 'plugins' },
  files: {
    agents: 'agents',
    servers: { path: 'mcp.json', table: 'mcpServers' },
  },
};
