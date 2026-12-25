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

import type { DoctorContext, DoctorRule } from '../../contracts/index.js';
import { object } from '../../shared/json.js';
import {
  isNativeAgentCompatible,
  runNativeAgentCommand,
} from '../shared/doctor/native-agent.js';
import { minimumClaudeCodeVersion, supportsClientComposed } from './version.js';

export function checkClaudeCodeAgent(context: DoctorContext): DoctorRule[] {
  const isExecutableCompatible = async (
    signal: AbortSignal,
  ): Promise<boolean> => {
    // Both child processes must release their working directory before this check returns.
    const [compatible, version] = await Promise.allSettled([
      isNativeAgentCompatible(
        context,
        'claude',
        ['--help'],
        [
          '--print',
          '--input-format',
          '--output-format',
          '--verbose',
          '--no-session-persistence',
          '--mcp-config',
        ],
        signal,
      ),
      runNativeAgentCommand(context, 'claude', ['--version'], signal),
    ]);
    if (compatible.status === 'rejected') throw compatible.reason;
    if (version.status === 'rejected') throw version.reason;
    return compatible.value && supportsClientComposed(version.value);
  };
  const isAuthenticated = (signal: AbortSignal): Promise<boolean> =>
    isClaudeAuthenticated(context, signal);

  return [
    {
      id: 'executable',
      check: isExecutableCompatible,
      reason: `Claude Code requires version ${minimumClaudeCodeVersion} or newer and the required CLI options. Check ${context.binding.name}.config.executable and upgrade the native CLI.`,
    },
    {
      id: 'doctor',
      reason:
        'Claude Code doctor exposes text diagnostics without a machine-readable health report; run claude doctor for installation details.',
    },
    {
      id: 'authentication',
      check: isAuthenticated,
      reason:
        'Claude Code has no valid authentication status. Check executable, upgrade the native CLI and configure authentication with claude auth login.',
    },
    {
      id: 'model-access',
      reason:
        'Native preflight does not establish model-service reachability or model availability. Verify model access in the native client before running RSI.',
    },
  ];
}

async function isClaudeAuthenticated(
  context: DoctorContext,
  signal: AbortSignal,
): Promise<boolean> {
  const help = await runNativeAgentCommand(
    context,
    'claude',
    ['auth', 'status', '--help'],
    signal,
  );
  if (!/(?:^|\s)--json(?:\s|$)/m.test(help)) return false;
  const stdout = await runNativeAgentCommand(
    context,
    'claude',
    ['auth', 'status', '--json'],
    signal,
    [0, 1],
  );
  try {
    return object(JSON.parse(stdout)).loggedIn === true;
  } catch {
    return false;
  }
}
