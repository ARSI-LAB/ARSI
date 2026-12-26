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

import { cache } from './cache.js';

import type { Installation } from '../adapter.js';
export const profile: Installation = {
  cache,
  registeredOnly: ['plugins'],
  home: '.kimi',
  env: 'KIMI_SHARE_DIR',
  cli: 'kimi',
  registries: {
    'plugins/installed.json': { plugins: 'index' },
    'mcp.json': { servers: 'mcpServers' },
  },
  register: (url) => ({ transport: 'http', url }),
  disabledServer: true,
  directories: { skills: 'skills', plugins: 'plugins' },
  files: {
    agents: 'agents',
    servers: { path: 'mcp.json', table: 'mcpServers' },
  },
};
