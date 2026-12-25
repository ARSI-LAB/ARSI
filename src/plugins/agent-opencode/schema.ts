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
import {
  nativeOptionEnvironmentReference,
  nativeOptionsSchema,
} from '../shared/native-agent/options.js';

export type AgentOpenCodeConfig = {
  executable?: string;
  options?: string[];
  timeoutMs?: number;
};

const reservedFlags = [
  '-',
  '--',
  '-h',
  '--help',
  '-V',
  '--version',
  '--standalone',
  '--no-standalone',
  '--server',
  '--format',
  '--archived',
  '--no-archived',
  '--wizard',
  '--completions',
  '-v',
];
// The Effect CLI parses each short option before an attached value.
const reservedShortOptionGroup = '-[^-=][^=]*[hVv]';
export const argvOptionsSchema = nativeOptionsSchema(reservedFlags, [
  reservedShortOptionGroup,
]);

export const configSchema = {
  'x-rsi-agent-timeout': 'timeoutMs',
  type: 'object',
  additionalProperties: false,
  properties: {
    executable: { type: 'string', minLength: 1, default: 'opencode' },
    options: nativeOptionsSchema(reservedFlags, [
      // A reference before the value can change the short option group.
      `(?![^=]*${nativeOptionEnvironmentReference.source})${reservedShortOptionGroup}`,
    ]),
    timeoutMs: { type: 'integer', minimum: 1, maximum: 2147483647 },
  },
} satisfies JsonSchema;
