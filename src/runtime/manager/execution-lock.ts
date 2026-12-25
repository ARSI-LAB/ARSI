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

import { mkdir, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { check, lock } from 'proper-lockfile';
import type { ResourceGate } from '../evolution/exclusion.js';
import { safeId } from '../storage/index.js';

/** Lock acquisition and read-only observation must use the same heartbeat window. */
export const executionLockTiming = { stale: 60_000, update: 10_000 };

export function executionLockPath(directory: string, id: string): string {
  return join(directory, 'locks', safeId(id));
}

export function watchdogLockPath(directory: string, id: string): string {
  return join(directory, 'watchdogs', safeId(id));
}

function hasFreshLock(path: string): Promise<boolean> {
  return check(path, { realpath: false, stale: executionLockTiming.stale });
}

/** Ownership checks before mutation propagate errors reading the guardian lock. */
export function isWatchdogActive(
  directory: string,
  id: string,
): Promise<boolean> {
  return hasFreshLock(watchdogLockPath(directory, id));
}

/** Under the resource gate, worker locks require recovery even after expiry.
 * A guardian protects the gap between workers only while its lease is current. */
export async function* experimentLocks(
  directory: string,
): AsyncGenerator<{ id: string; blocksApply: boolean }> {
  for (const kind of ['locks', 'watchdogs']) {
    let entries: string[];
    try {
      entries = await readdir(join(directory, kind));
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        continue;
      throw error;
    }
    for (const entry of entries) {
      if (!entry.endsWith('.lock')) continue;
      const id = entry.slice(0, -5);
      yield {
        id,
        blocksApply:
          kind === 'locks' || (await isWatchdogActive(directory, id)),
      };
    }
  }
}

/** Establish exclusive ownership while holding the workspace resource gate. */
export async function acquireExecutionLock(
  directory: string,
  id: string,
  gate: ResourceGate,
  controller: AbortController,
): Promise<() => Promise<void>> {
  const path = executionLockPath(directory, id);
  await mkdir(dirname(path), { recursive: true });
  gate.assertOwned();
  return lock(path, {
    realpath: false,
    ...executionLockTiming,
    retries: 0,
    onCompromised: (error) => controller.abort(error),
  });
}

/** A fresh lock confirms Runtime ownership, not model progress or task health. */
export async function isExecutionActive(
  directory: string | undefined,
  id: string,
): Promise<boolean> {
  if (!directory) return false;
  try {
    return await hasFreshLock(executionLockPath(directory, id));
  } catch {
    // An unreadable lock cannot establish that an execution owner is alive.
    return false;
  }
}
