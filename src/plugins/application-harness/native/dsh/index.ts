// Copyright 2026 Huawei Technologies Co., Ltd.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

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
