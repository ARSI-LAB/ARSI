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

import { createHash } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Compare live snapshot trees, including empty directories and files omitted by artifact capture. */
export async function directoryFingerprint(root: string): Promise<string> {
  const digest = createHash('sha256');
  const visit = async (path: string, name: string): Promise<void> => {
    const info = await lstat(path);
    if (!info.isDirectory() && !info.isFile())
      throw new Error('Unexpected linked or special snapshot entry: ' + path);
    const hash = info.isFile()
      ? createHash('sha256')
          .update(await readFile(path))
          .digest('hex')
      : null;
    digest.update(JSON.stringify([name, info.mode & 0o777, hash]) + '\n');
    if (info.isDirectory())
      for (const child of (await readdir(path)).sort())
        await visit(join(path, child), name ? name + '/' + child : child);
  };
  await visit(root, '');
  return digest.digest('hex');
}
