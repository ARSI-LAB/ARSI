import { modules } from './modules.js';
import type { Installation } from '../adapter.js';
export const profile: Installation = {
  module: modules,
  home: '.config/opencode',
  env: 'OPENCODE_CONFIG_DIR',
  base: { env: 'XDG_CONFIG_HOME', directory: 'opencode' },
  cli: 'opencode',
  registries: { 'opencode.json': { servers: 'mcp' } },
  register: (url) => ({ type: 'remote', url, oauth: false }),
  extra: (key, value) => key === 'oauth' && value === false,
  disabledServer: true,
  directories: { skills: 'skills', plugins: 'plugins' },
  files: {
    agents: 'agents',
    servers: { path: 'opencode.json', table: 'mcp', type: 'remote' },
  },
};
