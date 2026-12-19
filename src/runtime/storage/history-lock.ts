import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';

function hasCode(error: unknown, ...codes: string[]): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    codes.includes(String(error.code))
  );
}

async function removeEmpty(path: string): Promise<void> {
  try {
    await rmdir(path);
  } catch (error) {
    // Another contender can already have installed a new, nonempty directory.
    if (!hasCode(error, 'ENOENT', 'ENOTEMPTY', 'EEXIST')) throw error;
  }
}

async function reclaim(path: string): Promise<boolean> {
  try {
    const markers = await readdir(path);
    if (markers.length) {
      const name = markers[0]!;
      const match = /^(\d+)-[a-f0-9-]+$/.exec(name);
      if (markers.length !== 1 || !match)
        throw new Error('Invalid history lock owner');
      try {
        // A suspended local process still owns its publication. Only ESRCH proves exit.
        process.kill(Number(match[1]), 0);
        return false;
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
    throw error;
  }
}

/** Local runtime and guardian share one machine and PID namespace. Publish
 * a populated directory in one rename, so even a crash leaves a known owner. */
export async function lockHistory(
  journal: string,
): Promise<() => Promise<void>> {
  const path = journal + '.lock';
  const owner = process.pid + '-' + randomUUID();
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
