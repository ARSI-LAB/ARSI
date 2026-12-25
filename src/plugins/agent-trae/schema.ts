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

import type { JsonSchema } from '../../contracts/index.js';
import { nativeOptionsSchema } from '../shared/native-agent/options.js';

export type AgentTraeConfig = {
  executable?: string;
  options?: string[];
  timeoutMs?: number;
};

// The CLI accepts both TOML overrides and attached short-option values.
const reservedKeys = [
  'approval_policy',
  'sandbox_mode',
  'sandbox_workspace_write',
  'project_root_markers',
  'agents',
].join('|');

export const configSchema = {
  'x-rsi-agent-timeout': 'timeoutMs',
  type: 'object',
  additionalProperties: false,
  properties: {
    executable: { type: 'string', minLength: 1, default: 'traecli' },
    options: nativeOptionsSchema(
      [
        '-',
        '--',
        '-h',
        '--help',
        '-V',
        '-v',
        '--version',
        '-w',
        '--worktree',
        '--stdio',
        '--listen',
        '--session-source',
        '--code-mode-host',
      ],
      [
        '--ws-',
        '(?:daemon|proxy|generate-ts|generate-json-schema|help)$',
        `(?:(?:-c=?|--config=)\\s*)?\\s*["']?(?:${reservedKeys})["']?\\s*(?:=|\\.)`,
      ],
    ),
    timeoutMs: { type: 'integer', minimum: 1, maximum: 2147483647 },
  },
} satisfies JsonSchema;
