import type { Installation } from '../adapter.js';
export const profile: Installation = {
  home: '.kimi',
  env: 'KIMI_SHARE_DIR',
  cli: 'kimi',
  register: (url) => ({ transport: 'http', url }),
  disabledServer: true,
  directories: { skills: 'skills', plugins: 'plugins' },
  files: {
    agents: 'agents',
    servers: { path: 'mcp.json', table: 'mcpServers' },
  },
};
