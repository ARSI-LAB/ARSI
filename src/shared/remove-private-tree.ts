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

import { chmod, lstat, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

/** Remove a private work tree after its writer has finished, including read-only directories. */
export async function removePrivateTree(
  path: string,
  maxRetries = 2,
): Promise<void> {
  try {
    await rm(path, { recursive: true, force: true, maxRetries });
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EACCES'))
      throw error;
    const release = async (directory: string): Promise<void> => {
      try {
        const info = await lstat(directory);
        // A link is itself removable. Its destination never belongs to this cleanup.
        if (!info.isDirectory()) return;
        if ((info.mode & 0o700) !== 0o700)
          await chmod(directory, (info.mode & 0o777) | 0o700);
        for (const name of await readdir(directory))
          await release(join(directory, name));
      } catch (error) {
        // After the first permission failure, rm can still finish removing
        // siblings between lstat and chmod or readdir.
        if (
          !(
            error instanceof Error &&
            'code' in error &&
            error.code === 'ENOENT'
          )
        )
          throw error;
      }
    };
    await release(path);
    await rm(path, { recursive: true, force: true });
  }
}
