import type { Installation } from '../adapter.js';
export const profile: Installation = {
  home: '.qwen',
  env: 'QWEN_HOME',
  cli: 'qwen',
  register: (url) => ({ httpUrl: url }),
  endpoint: 'httpUrl',
  extra: (key, value) => key === 'trust' && typeof value === 'boolean',
  checkServer(server) {
    if (server.trust === true)
      throw new TypeError(
        'Revoke MCP trust in Qwen Code and capture the installation again before changing the endpoint',
      );
  },
  directories: { skills: 'skills', plugins: 'extensions' },
  files: {
    agents: 'agents',
    servers: { path: 'settings.json', table: 'mcpServers' },
  },
};
