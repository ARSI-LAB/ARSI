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

import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { JsonObject } from '../../../contracts/index.js';
import { object, string } from '../../../shared/json.js';

// Native errors can contain paths, configuration and environment values.
// Report the failure class without echoing either output stream.
export function workspaceFailure(diagnostic: string, fallback: string): Error {
  if (/\b1223\b|orchestrator_helper_launch_canceled/i.test(diagnostic)) {
    return new Error(
      'Windows sandbox setup was canceled (1223). Check the Windows sandbox selection and setup in the Codex home used by this Agent.',
    );
  }
  if (/split filesystem read restrictions/i.test(diagnostic)) {
    return new Error(
      'The selected Windows sandbox cannot enforce the configured filesystem read restrictions.',
    );
  }
  if (/sandbox|setup helper/i.test(diagnostic)) {
    return new Error(
      'Codex sandbox initialization or command execution failed. Check the effective permissions and Codex home.',
    );
  }
  return new Error(fallback);
}

/** Only the app-server may run the command. The Doctor owns the temporary directory. */
export async function workspaceProbe(
  directory: string,
  session: JsonObject,
): Promise<{
  params: JsonObject;
  verify(response: unknown): Promise<void>;
}> {
  const token = randomUUID();
  await writeFile(join(directory, 'doctor-input.txt'), token, { flag: 'wx' });
  const command =
    process.platform === 'win32'
      ? [
          join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe'),
          '/d',
          '/c',
          'type doctor-input.txt > doctor-output.txt && type doctor-output.txt',
        ]
      : [
          '/bin/sh',
          '-c',
          'cat doctor-input.txt > doctor-output.txt && cat doctor-output.txt',
        ];
  // A named profile can carry read limits the legacy sandbox omits.
  const active = session.activePermissionProfile;
  const permissions: JsonObject =
    active == null
      ? { sandboxPolicy: object(session.sandbox) }
      : { permissionProfile: string(object(active).id) };
  return {
    params: { command, cwd: directory, timeoutMs: 10_000, ...permissions },
    async verify(response) {
      const result = object(response);
      if (result.exitCode !== 0) {
        const exit =
          typeof result.exitCode === 'number'
            ? String(result.exitCode)
            : 'missing';
        throw workspaceFailure(
          JSON.stringify(result),
          `Codex workspace shell failed (exit code ${exit}).`,
        );
      }
      if (result.stdout !== token)
        throw new Error(
          'The Codex workspace shell did not return the expected file contents.',
        );
      const output = await readFile(
        join(directory, 'doctor-output.txt'),
        'utf8',
      ).catch(() => {
        throw new Error(
          'The Codex workspace shell produced no readable output file.',
        );
      });
      if (output !== token)
        throw new Error(
          'The Codex workspace shell did not write the expected file contents.',
        );
    },
  };
}
