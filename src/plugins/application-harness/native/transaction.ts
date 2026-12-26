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

import { createHash, randomUUID } from 'node:crypto';
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  rename,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { checked, readData, maybeStat, type NativeLocation } from './files.js';
import { operation, authorize, type DeliverySelection } from './operations.js';

type File = NonNullable<Awaited<ReturnType<typeof readData>>>;
export type Change = {
  id: string;
  path: string;
  field?: string[];
  switch?: 'enable' | 'disable';
  command?: boolean;
  archive?: boolean;
  registry?: boolean;
  before: string | null;
  after: string | null;
  restore?: string;
  splice?: {
    offset: number;
    remove: string;
    insert: string;
    parentAbsent: boolean;
  };
  newDocument?: boolean;
  cacheDigest?: string;
  serverIdentity?: { before: string; after: string };
  executable?: boolean;
  mode?: number;
};

export interface FileChange {
  path: string;
  current?: File | undefined;
  next?: File | undefined;
}

interface FieldEditor {
  read(bytes: Buffer, field: string[]): string | null;
  update(bytes: Buffer, change: Change): Buffer;
  conflict(bytes: Buffer, field: string[]): boolean;
}

export async function compare(
  target: NativeLocation,
  requested: Change[],
  fields?: FieldEditor,
) {
  const files = new Map<string, FileChange>();
  const changes: Change[] = [];
  const conflicts: string[] = [];
  for (const item of requested) {
    if (item.field && !fields) throw new TypeError('Unsupported native field');
    if (!files.has(item.path)) {
      const current = await readData(target, item.path);
      files.set(item.path, { path: item.path, current, next: current });
    }
    const file = files.get(item.path)!;
    const actual = file.current
      ? item.field
        ? fields!.read(file.current.bytes, item.field)
        : file.current.bytes.toString('base64')
      : null;
    if (actual === item.after) continue;
    if (
      file.current &&
      item.field &&
      fields!.conflict(file.current.bytes, item.field)
    ) {
      conflicts.push(item.id + ' (private or unsupported MCP settings)');
      continue;
    }
    if (actual !== item.before) {
      conflicts.push(
        item.id + ' (' + (item.field?.join('.') ?? item.path) + ')',
      );
      continue;
    }
    if (item.field) {
      const fresh = !file.next;
      const source =
        file.next?.bytes ??
        Buffer.from(item.path.endsWith('.json') ? '{}' : '');
      const bytes = Buffer.from(fields!.update(source, item));
      if (fresh) item.newDocument = true;
      const empty = item.path.endsWith('.json') ? '{}' : '';
      file.next =
        item.newDocument && bytes.toString('utf8') === empty
          ? undefined
          : { mode: file.current?.mode ?? 0o600, bytes };
    } else if (item.after === null) {
      item.mode = file.current!.mode;
      file.next = undefined;
    } else
      file.next = {
        bytes: Buffer.from(item.after, 'base64'),
        mode:
          file.current?.mode ?? item.mode ?? (item.executable ? 0o700 : 0o600),
      };
    changes.push(item);
  }
  return {
    inspected: files,
    files: [...files.values()].filter((file) => file.current !== file.next),
    changes,
    conflicts,
  };
}

async function replace(
  target: NativeLocation,
  path: string,
  expected?: File,
  next?: File,
) {
  const dest = await checked(target, path);
  const unchanged = async () => {
    if (!isDeepStrictEqual(await readData(target, path), expected))
      throw new Error(
        'Concurrent ' + (target.solver ?? 'native') + ' edit at ' + path,
      );
  };
  if (!next) {
    await unchanged();
    return unlink(dest);
  }
  const stage = dest + '.arsi-' + randomUUID();
  await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
  await writeFile(stage, next.bytes, { mode: 0o600, flag: 'wx' });
  try {
    if (process.platform !== 'win32') await chmod(stage, next.mode);
    else next.mode = (await lstat(stage)).mode & 0o777;
    await unchanged();
    await rename(stage, dest);
  } catch (error) {
    await unlink(stage).catch(() => undefined);
    throw error;
  }
}

export const history = '.arsi-history';

// Ownership follows the actual directory across independent deliveries. A
// matching path alone is insufficient when a user has replaced a directory.
const ledger = history + '/managed-directories.json';
export type ManagedRoot = { path: string; removing: boolean };
async function identity(target: NativeLocation, dir: string) {
  const stat = await lstat(await checked(target, dir), { bigint: true });
  if (!stat.isDirectory()) throw new TypeError('Expected native directory');
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}

async function planDirectories(
  target: NativeLocation,
  changes: Change[],
  roots?: ReadonlyMap<string, ManagedRoot>,
) {
  const previous = roots?.size ? await readData(target, ledger) : undefined;
  const owned = new Map<string, string>(
    previous ? JSON.parse(previous.bytes.toString('utf8')) : [],
  );
  const removed = new Set<string>();
  const candidates = new Set<string>();
  const retained = new Set<string>();
  const prune: string[] = [];
  for (const change of changes) {
    const root = roots?.get(change.id)?.path;
    if (!root || change.field || !change.path.startsWith(root + '/')) continue;
    if (change.after === null) removed.add(change.path);
    for (
      let dir = posix.dirname(change.path);
      dir === root || dir.startsWith(root + '/');
      dir = posix.dirname(dir)
    ) {
      (change.after === null ? candidates : retained).add(dir);
    }
  }
  const conflicts: string[] = [];
  for (const dir of [...candidates].sort((a, b) => b.length - a.length)) {
    if (retained.has(dir) || !owned.has(dir)) continue;
    if (owned.get(dir) !== (await identity(target, dir))) {
      conflicts.push(dir + ' (directory replaced since delivery)');
      continue;
    }
    const children = await readdir(await checked(target, dir));
    if (children.every((child) => removed.has(dir + '/' + child))) {
      prune.push(dir);
      removed.add(dir);
    }
  }
  for (const [id, { path: root, removing }] of roots ?? []) {
    if (removing && owned.has(root) && !removed.has(root)) {
      conflicts.push(id + ' (unmanaged entries in native directory)');
    }
  }
  return { previous, owned, prune, conflicts };
}

async function saveDirectories(
  target: NativeLocation,
  previous: File | undefined,
  owned: Map<string, string>,
) {
  const next = owned.size
    ? { bytes: Buffer.from(JSON.stringify([...owned])), mode: 0o600 }
    : undefined;
  if (!isDeepStrictEqual(previous, next))
    await replace(target, ledger, previous, next);
}

export async function commitFiles(
  target: NativeLocation,
  files: FileChange[],
  changes: Change[],
  effect?: () => Promise<void>,
  managedRoots?: ReadonlyMap<string, ManagedRoot>,
) {
  const receipt = randomUUID();
  const directory = await checked(target, history);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const lock = await checked(target, history + '/lock');
  await mkdir(lock, { mode: 0o700 });
  const done: FileChange[] = [];
  const created: string[] = [];
  const pruned: string[] = [];
  let directories: Awaited<ReturnType<typeof planDirectories>> | undefined;
  try {
    directories = await planDirectories(target, changes, managedRoots);
    if (directories.conflicts.length)
      throw new Error(directories.conflicts.join(', '));
    // Only record directories we actually created under an adapter-approved
    // root. Never recursively delete a package or adopt an existing directory.
    for (const change of changes) {
      const root = managedRoots?.get(change.id)?.path;
      if (!root || change.field || !change.path.startsWith(root + '/'))
        continue;
      if (change.before === null && change.after !== null) {
        const parts = change.path.split('/');
        await mkdir(dirname(await checked(target, root)), {
          recursive: true,
          mode: 0o700,
        });
        for (let i = root.split('/').length; i < parts.length; ++i) {
          const dir = parts.slice(0, i).join('/');
          const dest = await checked(target, dir);
          if (await maybeStat(dest)) continue;
          await mkdir(dest, { mode: 0o700 });
          created.push(dir);
          directories.owned.set(dir, await identity(target, dir));
        }
      }
    }
    // Never store the full config or auth state, only the changed settings and files.
    const undo = [...changes].reverse().map((change) => ({
      ...change,
      ...(change.switch
        ? { switch: change.switch === 'disable' ? 'enable' : 'disable' }
        : {}),
      ...(change.serverIdentity && {
        serverIdentity: {
          before: change.serverIdentity.after,
          after: change.serverIdentity.before,
        },
      }),
      before: change.after,
      after: change.before,
    }));
    const record = JSON.stringify({ ...target, undo });
    if (Buffer.byteLength(record) > 8 * 1024 * 1024)
      throw new TypeError(
        'Recovery record exceeds 8 MiB. Select fewer resources.',
      );
    await writeFile(
      await checked(target, history + '/' + receipt + '.json'),
      record,
      {
        flag: 'wx',
        mode: 0o600,
      },
    );
    for (const file of files) {
      await replace(target, file.path, file.current, file.next);
      done.push(file);
    }
    for (const dir of directories.prune) {
      if (directories.owned.get(dir) !== (await identity(target, dir)))
        throw new Error('Concurrent native directory edit at ' + dir);
      await rmdir(await checked(target, dir));
      pruned.push(dir);
      directories.owned.delete(dir);
    }
    await effect?.();
    await saveDirectories(target, directories.previous, directories.owned);
    return receipt;
  } catch (error) {
    const failures: unknown[] = [];
    for (const file of done.reverse()) {
      try {
        await replace(target, file.path, file.next, file.current);
      } catch (rollbackError) {
        failures.push(rollbackError);
      }
    }
    for (const dir of created.reverse()) {
      try {
        await rmdir(await checked(target, dir));
      } catch (cleanupError) {
        failures.push(cleanupError);
      }
    }
    if (pruned.length && directories && !failures.length) {
      try {
        for (const dir of created) directories.owned.delete(dir);
        for (const dir of pruned)
          directories.owned.set(dir, await identity(target, dir));
        await saveDirectories(target, directories.previous, directories.owned);
      } catch (rollbackError) {
        failures.push(rollbackError);
      }
    }
    if (failures.length)
      throw new AggregateError(
        [error, ...failures],
        'Check native recovery receipt ' + receipt,
      );
    throw error;
  } finally {
    await rmdir(lock);
  }
}

function summary(value: string | null, setting: boolean) {
  if (value === null) return null;
  if (setting && /^(?:true|false|\d+)$/u.test(value)) return value;
  return (
    'sha256:' +
    createHash('sha256')
      .update(setting ? value : Buffer.from(value, 'base64'))
      .digest('hex')
  );
}

export async function finish(
  target: NativeLocation,
  {
    files,
    changes,
    conflicts,
  }: Omit<Awaited<ReturnType<typeof compare>>, 'inspected'>,
  limitations: string[],
  confirm?: boolean,
  effect?: () => Promise<void>,
  managedRoots?: ReadonlyMap<string, ManagedRoot>,
) {
  if (managedRoots?.size && !conflicts.length)
    conflicts.push(
      ...(await planDirectories(target, changes, managedRoots)).conflicts,
    );
  const receipt =
    confirm === true && changes.length > 0 && !conflicts.length
      ? await commitFiles(target, files, changes, effect, managedRoots)
      : undefined;
  return {
    ...target,
    conflicts,
    limitations,
    changes: changes.map((item) => ({
      id: item.id,
      path: item.path,
      field: item.field,
      before: summary(item.before, !!item.field),
      after: summary(item.after, !!item.field),
      operation: operation(item),
      action: operation(item) === 'delete' ? 'remove' : operation(item),
    })),
    ...(receipt ? { receipt } : {}),
  };
}

export async function readUndo(
  target: NativeLocation,
  receipt: string,
): Promise<Change[]> {
  const label = 'native';
  if (!/^[a-f0-9-]{36}$/u.test(receipt))
    throw new TypeError('Invalid ' + label + ' receipt');
  const data = await readData(target, history + '/' + receipt + '.json');
  if (!data) throw new TypeError('Missing ' + label + ' receipt');
  const record = JSON.parse(data.bytes.toString('utf8'));
  if (
    record.solver !== target.solver ||
    record.version !== target.version ||
    record.scope !== target.scope ||
    record.home !== target.home ||
    !Array.isArray(record.undo)
  )
    throw new TypeError(
      'Receipt belongs to a different ' + label + ' installation',
    );
  return record.undo;
}

export interface DeliveryRequest<T> extends DeliverySelection {
  target: T;
  baseline: string;
  candidate: string;
  expectedVersion?: string;
  confirm?: boolean;
}

// Both user requests and receipt replay use the same native preflight and
// commit path. Receipt identity is checked against the live location.
export function delivery<
  T extends { executable?: string },
  L extends NativeLocation,
  Context,
>(
  locate: (target: T) => Promise<L>,
  differences: (
    target: L,
    input: DeliveryRequest<T>,
  ) => Promise<{
    requested: Change[];
    context: Context;
    alias?: (id: string) => string | undefined;
  }>,
  prepare: (
    target: L,
    requested: Change[],
    context?: Context,
    executable?: string,
  ) => Promise<{
    plan: Parameters<typeof finish>[1];
    limitations: string[];
    effect?: () => Promise<void>;
    managedRoots?: ReadonlyMap<string, ManagedRoot>;
  }>,
  pinned?: string,
) {
  async function commit(
    target: L,
    changes: Change[],
    confirm: boolean | undefined,
    executable?: string,
    context?: Context,
  ) {
    const prepared = await prepare(target, changes, context, executable);
    return finish(
      target,
      prepared.plan,
      prepared.limitations,
      confirm,
      prepared.effect,
      prepared.managedRoots,
    );
  }
  return {
    async apply(input: DeliveryRequest<T>) {
      if (pinned && !input.expectedVersion)
        throw new Error(
          'A pinned ' + pinned + ' release is required for native apply',
        );
      const target = await locate(input.target);
      if (input.expectedVersion && target.version !== input.expectedVersion)
        throw new TypeError((pinned ?? 'Native') + ' version mismatch');
      const { requested, context, alias } = await differences(target, input);
      authorize(input, requested, alias);
      return commit(
        target,
        requested,
        input.confirm,
        input.target.executable,
        context,
      );
    },
    async rollback(input: T, receipt: string, confirm = false) {
      const target = await locate(input);
      return commit(
        target,
        await readUndo(target, receipt),
        confirm,
        input.executable,
      );
    },
  };
}
