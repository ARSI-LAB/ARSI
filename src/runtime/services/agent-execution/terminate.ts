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

import { spawn } from 'node:child_process';
import { join } from 'node:path';

/** Wait for Windows to terminate the owned CLI and its descendants. */
export async function terminateWindowsTree(pid: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const killer = spawn(
      join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
      ['/PID', String(pid), '/T', '/F'],
      { windowsHide: true, stdio: 'ignore' },
    );
    killer.once('error', reject);
    killer.once('close', (code) => {
      // taskkill also returns failure when the process already exited.
      if (code === 0) return resolve();
      try {
        process.kill(pid, 0);
        reject(new Error('Unable to terminate the native CLI process tree.'));
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ESRCH')
          resolve();
        else reject(error);
      }
    });
  });
}
