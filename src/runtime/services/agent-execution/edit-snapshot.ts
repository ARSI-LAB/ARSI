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

import { constants } from 'node:fs';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import {
  parseFileTree,
  type RuntimeContext,
  type FileTreeArtifact,
  type FileTreeFile,
} from '../../../contracts/index.js';
import {
  parseEditSnapshotItems,
  type EditSnapshotItem,
} from '../../../contracts/models/agent-edit-snapshot.js';
import { digest, object } from '../../../shared/json.js';
import {
  ArtifactEntryError,
  readArtifactFiles,
  artifactSourceError,
  removePrivateTree,
} from '../../storage/index.js';

function isMissing(error: unknown, includeInvalidParent = false): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'ENOENT' ||
      (includeInvalidParent && error.code === 'ENOTDIR'))
  );
}

export async function verifyEditSnapshot(
  context: RuntimeContext,
  ref: string,
): Promise<void> {
  const manifest = object(await context.artifacts.readJson(ref));
  if (
    manifest.kind !== 'agent-edit-snapshot' ||
    manifest.experimentId !== context.experimentId ||
    manifest.callId !== context.callId ||
    typeof manifest.text !== 'string'
  )
    throw new Error(`Invalid Agent edit snapshot ${ref}`);
  for (const item of parseEditSnapshotItems(manifest.items))
    if ('artifactRef' in item)
      parseFileTree(await context.artifacts.readJson(item.artifactRef));
}

export async function prepareAgentDeliveryDirectory(
  context: RuntimeContext,
  journalKey: string,
): Promise<string> {
  await mkdir(context.dataDirectory, { recursive: true });
  let directory = await realpath(context.dataDirectory);
  for (const segment of [
    'agent-delivery',
    digest({ experimentId: context.experimentId, journalKey }),
  ]) {
    directory = join(directory, segment);
    try {
      await mkdir(directory);
    } catch (error) {
      if (
        !(error instanceof Error && 'code' in error && error.code === 'EEXIST')
      )
        throw error;
    }
    if (!(await lstat(directory)).isDirectory())
      throw new ArtifactEntryError(
        'Agent delivery directory must be a regular directory',
      );
  }
  return directory;
}

export async function reopenEditDirectory(
  owner: string,
  workspace?: string,
): Promise<string | undefined> {
  if (workspace === undefined) return;
  if (!/^agent-task-[a-zA-Z0-9]{6}$/.test(workspace))
    throw new Error('Invalid Agent checkpoint workspace name');
  const directory = join(owner, workspace);
  try {
    if (
      !(await lstat(directory)).isDirectory() ||
      (await realpath(directory)) !== directory
    )
      return;
    await removePrivateTree(directory);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  await mkdir(directory);
  return directory;
}

export async function prepareEditAttempt(
  projectRef: string,
  paths: string[],
  context: RuntimeContext,
  owner: string,
  directory?: string,
): Promise<string> {
  directory ??= await mkdtemp(join(owner, 'agent-task-'));
  try {
    await context.artifacts.materialize(projectRef, directory);
    for (const path of paths)
      await mkdir(join(directory, path), { recursive: true });
    return directory;
  } catch (error) {
    await removePrivateTree(directory);
    throw error;
  }
}

async function verifiedRoot(directory: string): Promise<string> {
  const root = join(await realpath(dirname(directory)), basename(directory));
  if (!(await lstat(root)).isDirectory() || (await realpath(root)) !== root)
    throw new ArtifactEntryError('Agent replaced the task project directory');
  return root;
}

/** Read an unsealed editor workspace without writing an artifact or accepting a delivery. */
export async function inspectCandidate(
  directory: string,
): Promise<FileTreeArtifact> {
  const root = await verifiedRoot(directory);
  const candidate = await verifiedRoot(join(root, 'candidate'));
  return parseFileTree({
    kind: 'file-tree',
    files: await readArtifactFiles(candidate),
  });
}

/** Publish a single new workspace or registration file by rename after checking the live draft. */
export async function applyDraftEdits(
  directory: string,
  prior: FileTreeArtifact,
  edits: FileTreeFile[],
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  const { files } = parseFileTree({ kind: 'file-tree', files: edits });
  const [prefix, workspace] = files[0]!.path.split('/');
  if (
    prefix !== 'plugins' ||
    !workspace ||
    files.some(
      (f) => f.path.split('/').slice(0, 2).join('/') !== 'plugins/' + workspace,
    )
  )
    throw new Error('Invalid draft patch');
  const root = await verifiedRoot(directory);
  const staging = await mkdtemp(join(root, '.draft-'));
  try {
    for (const file of files) {
      const target = join(staging, file.path);
      await mkdir(dirname(target), { recursive: true });
      await using output = await open(target, 'wx', file.mode);
      await output.writeFile(Buffer.from(file.base64, 'base64'));
      // Draft digests include the declared mode, which umask can narrow on creation.
      if (process.platform !== 'win32') await output.chmod(file.mode);
    }
    const plugins = join(root, 'candidate', 'plugins');
    await verifiedRoot(join(root, 'candidate'));
    await mkdir(plugins, { recursive: true });
    await verifiedRoot(plugins);
    if (digest(await inspectCandidate(root)) !== digest(prior))
      throw new Error('Stale draft. Refresh plugin_inspect');
    signal.throwIfAborted();
    await rename(join(staging, 'plugins', workspace), join(plugins, workspace));
  } finally {
    await removePrivateTree(staging);
  }
}

/** Remove siblings independently so a locked entry cannot hide a second I/O failure. */
export async function removeSealedSession(
  owner: string,
): Promise<string | undefined> {
  let denied: string | undefined;
  const recordDenial = (error: unknown): boolean => {
    if (isMissing(error)) return true;
    if (
      !(error instanceof Error) ||
      !('code' in error) ||
      // A Windows process can keep its working directory busy past the
      // removal retries. The sealed delivery is already durable at this point.
      (error.code !== 'EPERM' &&
        error.code !== 'EACCES' &&
        error.code !== 'EBUSY')
    )
      throw error;
    denied ??= error.code;
    return false;
  };
  const remove = async (path: string): Promise<boolean> => {
    const info = await lstat(path);
    if (info.isDirectory()) {
      // Restore owner access on private directories only. Windows mode bits
      // do not describe ACLs and lack the execute bit even for readable dirs.
      if (process.platform !== 'win32' && (info.mode & 0o700) !== 0o700)
        await chmod(path, (info.mode & 0o777) | 0o700);
      const entries = await readdir(path).catch((error: unknown) => {
        if (
          !(
            error instanceof Error &&
            'code' in error &&
            error.code === 'EACCES'
          )
        )
          throw error;
        return readdir(path);
      });
      let empty = true;
      for (const name of entries)
        if (!(await remove(join(path, name)).catch(recordDenial)))
          empty = false;
      if (!empty) return false;
    }
    // At this point only a leaf, a link, or an empty directory remains.
    // Windows helpers can outlive the Agent. Give only the task directory
    // six linear backoffs (100 + 200 + ... + 600 ms) for its cwd lock to clear.
    const taskDirectory =
      process.platform === 'win32' &&
      info.isDirectory() &&
      dirname(path) === owner &&
      basename(path).startsWith('agent-task-');
    await removePrivateTree(path, taskDirectory ? 6 : undefined);
    return true;
  };
  try {
    if ((await verifiedRoot(owner)) !== owner)
      throw new ArtifactEntryError('Agent redirected its session directory');
    await remove(owner);
  } catch (error) {
    recordDenial(error);
  }
  return denied;
}

export async function captureAgentDirectory(
  context: RuntimeContext,
  directory: string,
  paths: string[],
): Promise<{ workspaceRef: string; directories: string[] }> {
  const root = await verifiedRoot(directory);
  const workspaceRef = await context.artifacts.capture(root);
  const directories: string[] = [];
  for (const path of paths) {
    try {
      if ((await lstat(join(root, path))).isDirectory()) directories.push(path);
    } catch (error) {
      if (!isMissing(error, true)) throw error;
    }
  }
  return { workspaceRef, directories };
}

function noteName(index: number): string {
  return String(index + 1).padStart(2, '0') + '.md';
}

async function readNote(
  directory: string,
  index: number,
): Promise<string | undefined> {
  const notes = join(directory, 'notes');
  const path = join(notes, noteName(index));
  try {
    if (!(await lstat(notes)).isDirectory())
      throw new ArtifactEntryError(
        'Expected a regular candidate notes directory',
      );

    if (!(await lstat(path)).isFile() || (await realpath(path)) !== path)
      throw new ArtifactEntryError(
        'Expected a regular candidate note inside the task project',
      );
  } catch (error) {
    if (isMissing(error, true)) return;
    throw error;
  }
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (!(await file.stat()).isFile())
      throw new ArtifactEntryError('Expected a regular candidate note');
    return await file.readFile('utf8');
  } finally {
    await file.close();
  }
}

async function captureNote(
  root: string,
  index: number,
): Promise<{ note?: string; noteError?: string }> {
  try {
    const note = await readNote(root, index);
    return note === undefined ? {} : { note };
  } catch (cause) {
    const error = await artifactSourceError(root, cause);
    if (!(error instanceof ArtifactEntryError)) throw error;
    return { noteError: error.message };
  }
}

export async function captureEditItems(
  context: RuntimeContext,
  directory: string,
  paths: string[],
  text: string,
  fixed?: EditSnapshotItem[],
): Promise<EditSnapshotItem[]> {
  let root: string | undefined;
  try {
    root = await verifiedRoot(directory);
  } catch (error) {
    if (
      !context.agentDelivery?.validateFile ||
      !(error instanceof ArtifactEntryError || isMissing(error, true))
    )
      throw error;
  }
  const items: EditSnapshotItem[] = [];
  for (const [index, relativePath] of paths.entries()) {
    context.signal.throwIfAborted();
    const prior = fixed?.[index];
    if (prior && 'artifactRef' in prior) {
      items.push(prior);
      continue;
    }
    if (!root) {
      items.push({
        error: 'Agent task project directory is missing or invalid',
      });
      continue;
    }
    const path = join(root, relativePath);
    let item: Extract<EditSnapshotItem, { artifactRef: string }>;
    try {
      try {
        if (
          !(await lstat(path)).isDirectory() ||
          (await realpath(path)) !== path
        )
          throw new ArtifactEntryError(
            `Expected a regular candidate directory: ${relativePath}`,
          );
      } catch (error) {
        if (!isMissing(error, true)) throw error;
        throw new ArtifactEntryError(
          `Missing candidate directory: ${relativePath}`,
        );
      }
      const artifactRef = await context.artifacts.capture(path);
      const reply =
        paths.length === 1 && relativePath === 'candidate' ? text.trim() : '';
      const rationale = reply ? {} : await captureNote(root, index);
      item = {
        artifactRef,
        reason: reply || rationale.note?.trim() || '',
        ...rationale,
      };
    } catch (cause) {
      const error = await artifactSourceError(root, cause);
      if (!(error instanceof ArtifactEntryError)) throw error;
      items.push({ error: error.message });
      continue;
    }
    items.push(item);
  }
  return items;
}

export async function restoreAcceptedEdits(
  context: RuntimeContext,
  directory: string,
  paths: string[],
  items: EditSnapshotItem[],
): Promise<void> {
  for (const [index, path] of paths.entries()) {
    context.signal.throwIfAborted();
    const item = items[index];
    if (!item || !('artifactRef' in item)) continue;
    const destination = join(directory, path);
    await removePrivateTree(destination);
    await context.artifacts.materialize(item.artifactRef, destination);
  }
  const notes = items.flatMap((item, index) =>
    'note' in item && item.note !== undefined
      ? [{ name: noteName(index), content: item.note }]
      : [],
  );
  if (!notes.length) return;
  const notesDirectory = join(directory, 'notes');
  try {
    await mkdir(notesDirectory, { recursive: true });
  } catch (error) {
    if (
      !(
        error instanceof Error &&
        'code' in error &&
        error.code === 'EEXIST' &&
        (await lstat(notesDirectory)).isFile()
      )
    )
      throw error;
    await rm(notesDirectory);
    await mkdir(notesDirectory);
  }
  for (const { name, content } of notes) {
    context.signal.throwIfAborted();
    await writeFile(join(notesDirectory, name), content);
  }
}
