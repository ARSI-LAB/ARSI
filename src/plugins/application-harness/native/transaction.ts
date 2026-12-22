import { createHash, randomUUID } from 'node:crypto';
import {
  chmod,
  lstat,
  mkdir,
  rename,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { checked, readData, type NativeLocation } from './files.js';
import { operation } from './operations.js';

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
        'Concurrent ' + (target.solver ?? 'Codex') + ' edit at ' + path,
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

export async function commitFiles(
  target: NativeLocation,
  files: FileChange[],
  changes: Change[],
  effect?: () => Promise<void>,
) {
  const receipt = randomUUID();
  const directory = await checked(target, history);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const lock = await checked(target, history + '/lock');
  await mkdir(lock, { mode: 0o700 });
  const done: FileChange[] = [];
  try {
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
    await effect?.();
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
) {
  const receipt =
    confirm === true && changes.length > 0 && !conflicts.length
      ? await commitFiles(target, files, changes, effect)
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
