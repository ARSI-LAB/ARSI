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
  home: '.dsh',
  env: 'DSH_HOME',
  cli: 'dsh',
  async locate(home) {
    const profiles = join(home, 'profiles');
    if (!(await maybeStat(profiles))) return home;
    return join(profiles, 'headless');
  },
  directories: { skills: 'skills', plugins: 'plugins' },
  files: {},
};
