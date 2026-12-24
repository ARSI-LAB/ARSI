import { bundles } from './plugins.js';
import { dshFields, dshSnapshot, dshUpdate } from './config.js';

import { join } from 'node:path';
import { maybeStat } from '../files.js';
import type { Installation } from '../adapter.js';
export const profile: Installation = {
  checkRole(role) {
    if (role === 'mcpServers')
      throw new Error('Select DSH MCP fields in nativeConfig.fields');
  },
  config: {
    path: 'cordis.patch.yml',
    fields: dshFields,
    snapshot: dshSnapshot,
    update: dshUpdate,
  },
  manifest: {
    group: 'plugins',
    file: 'package.json',
    compatible: (a, b) =>
      a.name === b.name &&
      !!(b.dsh as { bundle?: { patch?: unknown } })?.bundle?.patch,
  },
  registeredOnly: ['plugins'],
  home: '.dsh',
  env: 'DSH_HOME',
  cli: 'dsh',
  async locate(home) {
    const profiles = join(home, 'profiles');
    if (!(await maybeStat(profiles))) return home;
    return join(profiles, 'headless');
  },
  registries: { 'package.json': bundles },
  directories: { skills: 'skills', plugins: 'plugins' },
  files: {},
};
