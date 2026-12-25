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
    home: '.qwen',
    command: 'extensions',
    list: ['list'],
    toggle: (action, name) => [action, name, '--scope', 'user'],
    environment: (home) => ({
      QWEN_HOME: home,
      QWEN_CODE_MODELS_DEV_REFRESH: 'off',
    }),
  },
  registeredOnly: ['plugins'],
  home: '.qwen',
  env: 'QWEN_HOME',
  cli: 'qwen',
  register: (url) => ({ httpUrl: url }),
  endpoint: 'httpUrl',
  extra: (key, value) => key === 'trust' && typeof value === 'boolean',
  checkServer(server) {
    if (server.trust === true)
      throw new TypeError(
        'Revoke MCP trust in Qwen Code and capture the installation again before changing the endpoint',
      );
  },
  directories: { skills: 'skills', plugins: 'extensions' },
  files: {
    agents: 'agents',
    servers: { path: 'settings.json', table: 'mcpServers' },
  },
};
