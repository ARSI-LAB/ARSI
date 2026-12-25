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
import { parseDocument } from 'yaml';
import {
  isNativeAgentCompatible,
  runNativeAgentCommand,
} from '../shared/doctor/native-agent.js';

export function checkDshAgent(context: DoctorContext): DoctorRule[] {
  const isExecutableCompatible = (signal: AbortSignal): Promise<boolean> =>
    isNativeAgentCompatible(
      context,
      'dsh',
      ['--profile', 'headless', '--help'],
      ['--json'],
      signal,
    );
  const isProfileValid = (signal: AbortSignal): Promise<boolean> =>
    isDshProfileValid(context, signal);

  return [
    {
      id: 'executable',
      check: isExecutableCompatible,
      reason: `The CLI lacks required CLI options. Check ${context.binding.name}.config.executable and upgrade the native CLI.`,
    },
    {
      id: 'profile-config',
      check: isProfileValid,
      reason:
        'DSH returned invalid or unsupported headless configuration. Check executable and repair the native headless profile.',
    },
    {
      id: 'doctor',
      reason:
        'This DSH adapter has no native machine-readable health report. Configuration composition does not validate runtime model routes or stored credentials.',
    },
    {
      id: 'model-access',
      reason:
        'Native preflight does not establish model-service reachability or model availability. Verify model access in the native client before running RSI.',
    },
  ];
}

async function isDshProfileValid(
  context: DoctorContext,
  signal: AbortSignal,
): Promise<boolean> {
  const stdout = await runNativeAgentCommand(
    context,
    'dsh',
    ['--profile', 'headless', '--dump-config'],
    signal,
  );
  // Keep native expressions inert, and never include dump values or parser errors in diagnostics.
  const document = parseDocument(stdout, { logLevel: 'silent' });
  if (document.errors.length) return false;
  try {
    const value: unknown = document.toJS();
    return Array.isArray(value) && value.length > 0;
  } catch {
    return false;
  }
}
