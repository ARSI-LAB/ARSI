import { packages, jiuwenMarketplace } from './packages.js';

import type { Installation } from '../adapter.js';
export const profile: Installation = {
  manifest: {
    group: 'packages',
    file: 'manifest.json',
    compatible: (a, b) => a.id === b.id && a.package_type === b.package_type,
  },
  registeredOnly: ['packages'],
  home: '.jiuwenswarm',
  env: 'JIUWENSWARM_DATA_DIR',
  base: { env: 'JIUWENSWARM_HOME', directory: '.jiuwenswarm' },
  registries: { [jiuwenMarketplace]: packages },
  directories: {
    skills: 'agent/workspace/skills',
    packages: 'agent/workspace/plugins/plugin_packages/built_in',
  },
  files: {},
};
