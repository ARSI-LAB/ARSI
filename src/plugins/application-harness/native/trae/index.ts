import type { Installation } from '../adapter.js';
export const profile: Installation = {
  home: '.trae',
  env: 'TRAE_HOME',
  cli: 'traecli',
  register: (url) => ({ url }),
  disabledServer: true,
  directories: { skills: 'skills', plugins: 'plugins' },
  files: {
    agents: 'agents',
    servers: { path: 'traecli.toml', table: 'mcp_servers' },
    pluginCache: 'plugins/cache/local',
  },
};
