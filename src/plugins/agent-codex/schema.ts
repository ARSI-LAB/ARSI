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

export type AgentCodexConfig = {
  executable?: string;
  options?: string[];
  timeoutMs?: number;
};

const overrideKeyPart = (key: string): string => `(?:${key}|"${key}"|'${key}')`;
const reservedOverrides = [
  'approval_policy',
  'project_root_markers',
  'sandbox_workspace_write',
  'sandbox_workspace_write.network_access',
  'features',
  'features.multi_agent',
  'agents',
  'agents.max_depth',
  'agents.[a-z0-9-]+.config_file',
].map((path) => path.split('.').map(overrideKeyPart).join('\\s*\\.\\s*'));

export const configSchema = {
  'x-rsi-agent-timeout': 'timeoutMs',
  type: 'object',
  additionalProperties: false,
  properties: {
    executable: { type: 'string', minLength: 1, default: 'codex' },
    options: nativeOptionsSchema(
      [
        '-',
        '--',
        '-h',
        '--help',
        '-V',
        '--version',
        '--listen',
        '--stdio',
        '--print-startup-config',
        '--startup-sign-out',
      ],
      [
        `(?:(?:-c=?|--config=)\\s*)?\\s*(?:${reservedOverrides.join('|')})\\s*=`,
        '(?:(?:--enable|--disable)=)?multi_agent$',
        '(?:daemon|proxy|generate-ts|generate-json-schema|generate-internal-json-schema|help)$',
      ],
    ),
    timeoutMs: {
      type: 'integer',
      minimum: 1,
      maximum: 2147483647,
    },
  },
} satisfies JsonSchema;
