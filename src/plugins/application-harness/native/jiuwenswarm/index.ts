import type { Installation } from '../adapter.js';
export const catalog = 'agent/workspace/plugins/plugin_packages';
export const jiuwenMarketplace = catalog + '/marketplace.json';
export const profile: Installation = {
  home: '.jiuwenswarm',
  env: 'JIUWENSWARM_DATA_DIR',
  base: { env: 'JIUWENSWARM_HOME', directory: '.jiuwenswarm' },
  directories: {
    skills: 'agent/workspace/skills',
    packages: 'agent/workspace/plugins/plugin_packages/built_in',
  },
  files: {},
};
