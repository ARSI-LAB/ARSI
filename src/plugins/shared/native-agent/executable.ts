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

import { access, readFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { executablePath } from '../doctor/executable.js';

/** Resolve native binaries and npm's Node launchers without invoking a shell. */
export async function nativeAgentCommand(
  executable: string,
): Promise<{ command: string; args: string[] }> {
  if (['.js', '.cjs', '.mjs'].includes(extname(executable).toLowerCase()))
    return { command: process.execPath, args: [resolve(executable)] };
  const path = await executablePath(executable, process.cwd());
  if (process.platform !== 'win32' || !/\.(cmd|bat)$/i.test(path))
    return { command: path, args: [] };
  const launcher = await readFile(path, 'utf8');
  // npm uses %dp0% and Corepack uses the batch parameter %~dp0.
  const match =
    /"%(?:dp0%|~dp0)[\\/]([^"\r\n]+\.(?:cjs|mjs|js|exe))"\s+%\*/i.exec(
      launcher,
    );
  if (!match)
    throw new Error(
      'Unsupported Windows CLI launcher; configure a native executable or JavaScript entrypoint.',
    );
  const entrypoint = resolve(dirname(path), match[1]);
  await access(entrypoint);
  return /\.exe$/i.test(entrypoint)
    ? { command: entrypoint, args: [] }
    : { command: process.execPath, args: [entrypoint] };
}
