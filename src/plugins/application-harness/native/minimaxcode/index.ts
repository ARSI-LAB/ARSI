import { parseListing } from './plugins.js';

import type { Installation } from '../adapter.js';
export const profile: Installation = {
  commands: {
    parse: parseListing,
    home: '.minimax',
    command: 'plugin',
    list: ['list', '--json'],
    toggle: (action, name) => [action, name + '@local'],
    environment: (home) => ({ MINIMAX_DATA_DIR: home }),
  },

  registeredOnly: ['plugins'],
  home: '.minimax',
  env: 'MINIMAX_DATA_DIR',
  cli: 'mcode',
  register: (url) => ({ type: 'http', url }),
  directories: { skills: 'skills', plugins: 'plugins' },
  files: {
    nestedAgents: true,
    agents: 'agents',
    servers: { path: 'mcp.json', table: 'mcpServers' },
  },
};
