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

import { parseListing } from './plugins.js';

import type { Installation } from '../adapter.js';
export const profile: Installation = {
  commands: {
    parse: parseListing,
    home: '.minimax',
    command: 'plugin',
    list: ['list', '--json'],
    toggle: (action, name) => [action, name + '@local'],
    environment: (home) => ({ MINIMAX_DATA_DIR: home }),
  },

  registeredOnly: ['plugins'],
  home: '.minimax',
  env: 'MINIMAX_DATA_DIR',
  cli: 'mcode',
  register: (url) => ({ type: 'http', url }),
  directories: { skills: 'skills', plugins: 'plugins' },
  files: {
    nestedAgents: true,
    agents: 'agents',
    servers: { path: 'mcp.json', table: 'mcpServers' },
  },
};
