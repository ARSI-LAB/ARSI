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

import { lstat, readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { safePart } from './format.js';

export interface NativeLocation {
  home: string;
  version: string;
  scope: 'user' | 'project';
  solver?: string;
}

export async function maybeStat(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

export async function checked(target: NativeLocation, relative: string) {
  const parts = relative.split('/');
  let path = target.home;
  if (!target.solver && target.scope === 'project' && parts[0] === 'skills') {
    path = dirname(path);
    parts.unshift('.agents');
  }
  for (const [index, part] of parts.entries()) {
    path = join(path, safePart(part));
    const stat = await maybeStat(path);
    if (
      stat &&
      !stat.isDirectory() &&
      (index !== parts.length - 1 || !stat.isFile() || stat.nlink !== 1)
    )
      throw new TypeError('Unsafe native path ' + relative);
  }
  return path;
}

export async function readData(target: NativeLocation, relative: string) {
  const path = await checked(target, relative);
  const stat = await maybeStat(path);
  if (!stat) return;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 8 * 1024 * 1024)
    throw new TypeError('Unsafe native file ' + relative);
  return { bytes: await readFile(path), mode: stat.mode & 0o777 };
}

export async function entries(target: NativeLocation, path: string) {
  const root = await checked(target, path);
  return (await maybeStat(root)) ? readdir(root, { withFileTypes: true }) : [];
}

export function checkPrivate(text: string) {
  // Inspect credential assignments in common JSON, YAML, TOML and shell forms.
  // Ignore free-standing references to environment variables in instructions.
  for (const entry of text.matchAll(
    /\b([a-z][a-z0-9_-]{0,127})\s*["']?\s*[:=]\s*\S/giu,
  )) {
    const key = entry[1]!.replace(/[-_]/gu, '').toLowerCase();
    if (
      /(?:apikey|token|password|passwd|secret|secretaccesskey|secretkey|privatekey|authorization|accesskeyid|credentials)$/u.test(
        key,
      )
    )
      throw new TypeError(
        'Refusing potential credential in selected native resource',
      );
  }
  if (
    /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-|ghp_|github_pat_)[a-z0-9_-]{12,}|\bBearer\s+[a-z0-9._~+/-]{12,}|https?:\/\/[^/\s:@]+:[^/\s@]+@/iu.test(
      text,
    )
  )
    throw new TypeError(
      'Refusing potential credential in selected native resource',
    );
}
