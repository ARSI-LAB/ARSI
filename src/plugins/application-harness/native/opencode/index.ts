import type { Installation } from '../adapter.js';
export const profile: Installation = {
  home: '.config/opencode',
  env: 'OPENCODE_CONFIG_DIR',
  base: { env: 'XDG_CONFIG_HOME', directory: 'opencode' },
  cli: 'opencode',
  register: (url) => ({ type: 'remote', url, oauth: false }),
  extra: (key, value) => key === 'oauth' && value === false,
  disabledServer: true,
  directories: { skills: 'skills', plugins: 'plugins' },
  files: {
    agents: 'agents',
    servers: { path: 'opencode.json', table: 'mcp', type: 'remote' },
  },
};
