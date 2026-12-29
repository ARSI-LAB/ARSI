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
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { digest } from '../../shared/json.js';

function hasCode(error: unknown, ...codes: string[]): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    codes.includes(String(error.code))
  );
}

async function removeEmpty(path: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rmdir(path);
      return;
    } catch (error) {
      // Another contender can already have installed a new, nonempty directory.
      if (hasCode(error, 'ENOENT', 'ENOTEMPTY', 'EEXIST')) return;
      // Windows reports a transient EPERM while a second handle is closing
      // the same empty lock directory. Never remove a successor's marker.
      if (
        process.platform !== 'win32' ||
        !hasCode(error, 'EPERM') ||
        attempt >= 3
      )
        throw error;
      await delay(10 << attempt);
    }
  }
}

const run = promisify(execFile);
let ownBirth: Promise<string | undefined> | undefined;

// Only a positive mismatch can disprove ownership of a live PID. Restricted
// environments without a birth identifier retain the lock until the PID exits.
async function processBirth(pid: number): Promise<string | undefined> {
  try {
    if (process.platform === 'linux') {
      const stat = await readFile('/proc/' + pid + '/stat', 'utf8');
      // Field 22 is the process start tick. The command can contain spaces and ')'.
      const tick = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
      if (tick && /^\d+$/.test(tick))
        return digest([
          await readFile('/proc/sys/kernel/random/boot_id', 'utf8'),
          tick,
        ]);
    } else if (process.platform === 'darwin') {
      const { stdout } = await run(
        '/bin/ps',
        ['-p', String(pid), '-o', 'lstart='],
        {
          env: { LC_ALL: 'C', TZ: 'UTC' },
          timeout: 1500,
        },
      );
      if (stdout.trim()) return digest(stdout.trim());
    } else if (process.platform === 'win32' && process.env.SystemRoot) {
      const shell = join(
        process.env.SystemRoot,
        'System32',
        'WindowsPowerShell',
        'v1.0',
        'powershell.exe',
      );
      const { stdout } = await run(
        shell,
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '(Get-Process -Id ' +
            pid +
            ' -ErrorAction Stop).StartTime.ToUniversalTime().Ticks',
        ],
        { timeout: 4000, windowsHide: true },
      );
      if (/^\d+$/.test(stdout.trim())) return digest(stdout.trim());
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function birth(pid: number): Promise<string | undefined> {
  return pid === process.pid
    ? (ownBirth ??= processBirth(pid))
    : processBirth(pid);
}

async function reclaim(path: string): Promise<boolean> {
  try {
    const markers = await readdir(path);
    if (markers.length) {
      const name = markers[0]!;
      const match = /^([1-9]\d*)-(unknown|[a-f0-9]{64})-[a-f0-9-]+$/.exec(name);
      if (markers.length !== 1 || !match)
        throw new Error('Invalid history lock owner');
      try {
        const pid = Number(match[1]);
        process.kill(pid, 0);
        if (match[2] === 'unknown') return false;
        const current = await birth(pid);
        if (!current || current === match[2]) return false;
      } catch (error) {
        if (hasCode(error, 'EPERM')) return false;
        if (!hasCode(error, 'ESRCH')) throw error;
      }
      // Never recursively remove the shared path. A delayed reaper can only
      // remove this particular dead owner's marker, never a successor's.
      await rmdir(join(path, name));
    }
    await removeEmpty(path);
    return true;
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return true;
    // A concurrent release can also leave the directory pending deletion
    // during readdir. Retry only within the acquisition deadline.
    if (process.platform === 'win32' && hasCode(error, 'EPERM')) return false;
    throw error;
  }
}

/** Local runtime and guardian share one machine and PID namespace. Publish
 * a populated directory in one rename, so even a crash leaves a known owner. */
export async function lockHistory(
  journal: string,
): Promise<() => Promise<void>> {
  const path = journal + '.lock';
  const owner = [
    process.pid,
    (await birth(process.pid)) ?? 'unknown',
    randomUUID(),
  ].join('-');
  const staged = path + '.' + owner;
  await mkdir(staged, { mode: 0o700 });
  try {
    await mkdir(join(staged, owner), { mode: 0o700 });
    const until = performance.now() + 12_000;
    let wait = 10;
    for (;;) {
      try {
        await rename(staged, path);
        break;
      } catch (error) {
        if (!hasCode(error, 'ENOTEMPTY', 'EEXIST', 'EPERM', 'EACCES'))
          throw error;
        if (performance.now() >= until)
          throw new Error('Timed out waiting for history publication', {
            cause: error,
          });
        if (await reclaim(path)) continue;
        await delay(wait);
        wait = Math.min(200, wait * 2);
      }
    }
  } catch (error) {
    await removeEmpty(join(staged, owner));
    await removeEmpty(staged);
    throw error;
  }
  return async () => {
    await rmdir(join(path, owner));
    await removeEmpty(path);
  };
}
