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

import { mkdir, realpath, rm } from 'node:fs/promises';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';
import { solverResourceFormat } from 'arsi-evaluator';
import { checkPrivate } from './files.js';
import { saveFile, safePart, type ResourceFile } from './format.js';
export function inspectContent(file: ResourceFile) {
  if (solverResourceFormat.isCredentialFile(file.path))
    throw new TypeError('Refusing private native path');
  for (const part of file.path.split('/')) {
    safePart(part);
    if (
      solverResourceFormat.isCredentialFile(part) ||
      /^credentials\./iu.test(part)
    )
      throw new TypeError('Refusing private native path');
  }
  checkPrivate(Buffer.from(file.data, 'base64').toString('utf8'));
}

export async function captureFiles<T>(
  destination: string,
  excluded: string[],
  capture: (
    save: (file: ResourceFile) => Promise<void>,
    output: string,
  ) => Promise<T>,
) {
  const dest = resolve(destination);
  const output = join(await realpath(dirname(dest)), basename(dest));
  for (const root of excluded) {
    const rel = relative(root, output);
    if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
      throw new TypeError('Capture outside the native home and project skills');
  }
  await mkdir(output, { mode: 0o700 });
  try {
    let size = 0;
    async function save(file: ResourceFile) {
      inspectContent(file);
      if ((size += file.data.length) > 45 * 1024 * 1024)
        throw new TypeError('Native selection too large');
      await saveFile(output, file);
    }
    return await capture(save, output);
  } catch (error) {
    await rm(output, { recursive: true, force: true });
    throw error;
  }
}
