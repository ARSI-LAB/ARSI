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

import type { Installation } from '../adapter.js';
export const profile: Installation = {
  home: '.pi/agent',
  env: 'PI_CODING_AGENT_DIR',
  cli: 'pi',
  registries: { 'mcp.json': { servers: 'mcpServers' } },
  register: (url) => ({ url, exposure: 'direct' }),
  extra: (key, value) => key === 'exposure' && value === 'direct',
  disabledServer: true,
  directories: { skills: 'skills', extensions: 'extensions' },
  files: {
    servers: { path: 'mcp.json', table: 'mcpServers' },
    settings: {
      path: 'settings.json',
      keys: [
        'defaultThinkingLevel',
        'quietStartup',
        'hideThinkingBlock',
        'theme',
      ],
    },
  },
};
