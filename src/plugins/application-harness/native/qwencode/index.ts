import { parseListing } from './plugins.js';

import type { Installation } from '../adapter.js';
export const profile: Installation = {
  commands: {
    parse: parseListing,
    home: '.qwen',
    command: 'extensions',
    list: ['list'],
    toggle: (action, name) => [action, name, '--scope', 'user'],
    environment: (home) => ({
      QWEN_HOME: home,
      QWEN_CODE_MODELS_DEV_REFRESH: 'off',
    }),
  },
  registeredOnly: ['plugins'],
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
