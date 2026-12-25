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

import { execFile } from 'node:child_process';
import { lstat, mkdtemp, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { parse } from 'smol-toml';
import { safePart } from '../format.js';
import { pluginId } from '../format.js';

import { entries } from '../files.js';
export {
  entries,
  readData,
  checkPrivate,
  checked,
  maybeStat,
} from '../files.js';

export type CodexHomeTarget = Omit<
  import('../inventory.js').NativeHomeTarget,
  'solver'
>;

// Never use a project-local binary found by resolving a bare name in the target home.
export async function locate(target: CodexHomeTarget) {
  const scope = target.scope ?? 'user';
  if (!['user', 'project'].includes(scope) || !target.home?.trim())
    throw new TypeError('Expected an explicit Codex home');
  const home = resolve(target.home);
  if (
    !(await lstat(home)).isDirectory() ||
    (await realpath(home)) !== home ||
    (scope === 'project' && basename(home) !== '.codex')
  )
    throw new TypeError(
      'Expected a real Codex home directory (.codex for project scope)',
    );
  const executable = target.executable ?? 'codex';
  const directory = await mkdtemp(join(tmpdir(), 'codex-version-'));
  try {
    const { stdout } = await promisify(execFile)(executable, ['--version'], {
      windowsHide: true,
      cwd: directory,
      timeout: 10000,
      maxBuffer: 4096,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        HOME: directory,
        USERPROFILE: directory,
        CODEX_HOME: directory,
      },
    });
    const version = /^codex(?:-cli)?\s+(\d+\.\d+\.\d+[\w.-]*)$/u.exec(
      stdout.trim(),
    )?.[1];
    if (!version) throw new TypeError('Unrecognized Codex CLI version');
    return { home, version, scope };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export type Location = Awaited<ReturnType<typeof locate>>;

export function parseConfig(
  bytes: Buffer | undefined,
): Record<string, unknown> {
  try {
    return parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new TypeError('Invalid Codex config.toml');
  }
}

export async function cacheRoot(target: Location, id: string) {
  if (!pluginId.test(id) || target.scope === 'project')
    throw new TypeError(
      'Plugin cache requires a user-level plugin@marketplace',
    );
  const [name, marketplace] = id.split('@');
  const root = 'plugins/cache/' + marketplace + '/' + name;
  const results = [];
  for (const item of await entries(target, root)) {
    if (!item.isDirectory()) continue;
    // Even an empty higher version can shadow a valid Codex installation.
    results.push(item);
  }
  if (results.length !== 1)
    throw new TypeError('Missing or ambiguous Codex plugin version for ' + id);
  return root + '/' + safePart(results[0]!.name);
}
