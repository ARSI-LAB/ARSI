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
