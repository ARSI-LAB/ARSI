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

import {
  open,
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
  readdir,
  lstat,
  chmod,
  rm,
  link,
} from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { join, resolve, relative, dirname, isAbsolute, sep } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type {
  ArtifactStore,
  FactStore,
  JsonObject,
  JsonValue,
  Workspace,
  WorkspaceService,
  FileTreeFile,
} from '../../contracts/index.js';
import { parseFileTree } from '../../contracts/index.js';
import { validateFileTreePath } from '../../contracts/models/file-tree.js';
import { canonical, digest, object, string, json } from '../../shared/json.js';
import {
  readMember,
  restoreMember,
  scanFileTree,
  type FileTreeMember,
} from './file-tree-index.js';
import { renameFileWithRetry } from './rename-file.js';

import { excludedArtifactEntries } from '../../shared/artifact-entries.js';

export function safeId(id: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id))
    throw new Error(`Unsafe identifier ${id}`);
  return id;
}
export function inside(root: string, path: string): string {
  const target = resolve(root, path);
  const local = relative(root, target);
  if (isAbsolute(local) || local === '..' || local.startsWith('../'))
    throw new Error(`Path escapes workspace: ${path}`);
  return target;
}
export async function atomic(path: string, value: unknown): Promise<void> {
  await atomicText(path, canonical(value));
}

export async function atomicText(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  let published = false;
  try {
    await writeFile(temp, text, { mode: 0o600, flag: 'wx' });
    await renameFileWithRetry(temp, path);
    published = true;
  } finally {
    // Rename consumes the temporary path; a confirmed publication needs no cleanup.
    if (!published) await rm(temp, { force: true });
  }
}

export { removePrivateTree } from '../../shared/remove-private-tree.js';

export class ArtifactEntryError extends Error {}
/** The supplied content cannot be kept as a retryable Agent checkpoint. */
export class ArtifactAdmissionError extends Error {}

/** Classify an OS read failure only when an entry in the Agent's own work tree explains it. */
export async function artifactSourceError(
  directory: string,
  error: unknown,
): Promise<unknown> {
  if (
    !(
      error instanceof Error &&
      'code' in error &&
      (error.code === 'EACCES' || error.code === 'ELOOP') &&
      'path' in error &&
      typeof error.path === 'string'
    )
  )
    return error;
  const local = relative(directory, error.path);
  if (isAbsolute(local) || local === '..' || local.startsWith('..' + sep))
    return error;
  let path = directory;
  for (const part of ['', ...local.split(sep)]) {
    path = join(path, part);
    const entry = await lstat(path);
    const name = relative(directory, path) || '.';
    if (entry.isSymbolicLink())
      return new ArtifactEntryError(`Symbolic link rejected: ${name}`, {
        cause: error,
      });
    const required = entry.isDirectory() ? 0o500 : 0o400;
    if (
      error.code === 'EACCES' &&
      entry.uid === process.geteuid?.() &&
      (entry.mode & required) !== required
    )
      return new ArtifactEntryError(`Unreadable artifact entry: ${name}`, {
        cause: error,
      });
  }
  return error;
}

interface Entry {
  path: string;
  mode: number;
  size: number;
}
async function listFiles(directory: string): Promise<Entry[]> {
  const files: Entry[] = [];
  const walk = async (root: string): Promise<void> => {
    const names = await readdir(root);
    names.sort();
    for (const name of names) {
      if (excludedArtifactEntries.includes(name)) continue;
      const path = join(root, name);
      const stat = await lstat(path);
      if (stat.isSymbolicLink())
        throw new ArtifactEntryError(
          `Symbolic link rejected: ${relative(directory, path)}`,
        );
      if (stat.isDirectory()) await walk(path);
      else if (stat.isFile()) {
        files.push({
          path: relative(directory, path).split(sep).join('/'),
          mode: stat.mode & 0o777,
          size: stat.size,
        });
      } else
        throw new ArtifactEntryError(
          `Special file rejected: ${relative(directory, path)}`,
        );
    }
  };
  await walk(directory);
  return files;
}

async function loadFiles(
  directory: string,
  entries: Entry[],
): Promise<FileTreeFile[]> {
  const files: FileTreeFile[] = [];
  for (const { path, mode } of entries)
    files.push({
      path,
      mode,
      base64: (await readFile(join(directory, path))).toString('base64'),
    });
  return files;
}
export async function readArtifactFiles(
  directory: string,
): Promise<FileTreeFile[]> {
  return loadFiles(directory, await listFiles(directory));
}

const streamingThreshold = 8 * 1024 * 1024;
async function fileDigest(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export class ArtifactSizeError extends Error {}

export class FileArtifacts implements ArtifactStore {
  constructor(
    readonly directory: string,
    private readonly admitFiles?: (files: FileTreeFile[]) => void,
  ) {}
  private path(ref: string): string {
    if (!/^artifact:[a-f0-9]{64}$/.test(ref))
      throw new Error('Invalid artifact reference');
    return join(this.directory, ref.slice(9) + '.json');
  }
  async putJson(value: unknown): Promise<string> {
    json(value);
    const ref = `artifact:${digest(value)}`;
    const destination = this.path(ref);
    await mkdir(this.directory, { recursive: true });
    const temp = join(this.directory, `.${randomUUID()}.tmp`);
    try {
      await writeFile(temp, canonical(value), { flag: 'wx', mode: 0o600 });
      try {
        await link(temp, destination);
      } catch (error) {
        if (
          !(
            error instanceof Error &&
            'code' in error &&
            error.code === 'EEXIST'
          )
        )
          throw error;
        if (canonical(await this.readJson(ref)) !== canonical(value))
          throw new Error('Artifact collision');
      }
      return ref;
    } finally {
      await rm(temp, { force: true });
    }
  }
  /** Opaque references only. Canonical bytes are exactly what putJson and capture hash. */
  async verify(ref: string): Promise<void> {
    const path = this.path(ref);
    if ((await lstat(path)).size < streamingThreshold) {
      await this.readJson(ref);
      return;
    }
    if ('artifact:' + (await fileDigest(path)) !== ref)
      throw new Error('Artifact digest mismatch');
  }
  async readJson(ref: string, maxBytes?: number): Promise<JsonValue> {
    const file = await open(this.path(ref), 'r');
    let value: unknown;
    try {
      if (maxBytes !== undefined && (await file.stat()).size > maxBytes)
        throw new ArtifactSizeError(
          'Artifact exceeds the dashboard size limit',
        );
      value = JSON.parse(await file.readFile('utf8'));
    } finally {
      await file.close();
    }
    json(value);
    if (`artifact:${digest(value)}` !== ref)
      throw new Error('Artifact digest mismatch');
    return value;
  }
  private async streamTree(
    directory: string,
    entries: Entry[],
  ): Promise<{ treeRef: string; entries: FileTreeMember[] }> {
    await mkdir(this.directory, { recursive: true });
    const temp = join(this.directory, `.${randomUUID()}.tmp`);
    const file = await open(temp, 'wx', 0o600);
    const hash = createHash('sha256');
    const members: FileTreeMember[] = [];
    let offset = 0;
    const write = async (text: string): Promise<void> => {
      await file.writeFile(text);
      hash.update(text);
      offset += Buffer.byteLength(text);
    };
    try {
      try {
        await write('{"files":[');
        for (const { path, mode } of entries) {
          if (members.length) await write(',');
          await write('{"base64":"');
          const start = offset;
          const member = createHash('sha256');
          // StringDecoder carries incomplete triples across short reads.
          for await (const chunk of createReadStream(join(directory, path), {
            encoding: 'base64',
            highWaterMark: 192 * 1024,
          })) {
            member.update(chunk);
            await write(chunk);
          }
          members.push({
            path,
            offset: start,
            length: offset - start,
            sha256: member.digest('hex'),
          });
          await write('","mode":' + mode + ',"path":' + canonical(path) + '}');
        }
        await write('],"kind":"file-tree"}');
      } finally {
        await file.close();
      }
      const digest = hash.digest('hex');
      const treeRef = 'artifact:' + digest;
      const target = this.path(treeRef);
      try {
        await link(temp, target);
      } catch (error) {
        if (
          !(
            error instanceof Error &&
            'code' in error &&
            error.code === 'EEXIST'
          )
        )
          throw error;
        if ((await fileDigest(target)) !== digest)
          throw new Error('Artifact collision');
      }
      return { treeRef, entries: members };
    } finally {
      await rm(temp, { force: true });
    }
  }
  async capture(directory: string): Promise<string> {
    const entries = await listFiles(directory);
    const files = this.admitFiles
      ? await loadFiles(directory, entries)
      : undefined;
    try {
      if (files) this.admitFiles?.(files);
    } catch (cause) {
      throw new ArtifactAdmissionError(
        cause instanceof Error ? cause.message : 'Rejected artifact',
        { cause },
      );
    }
    const seen = new Set<string>();
    try {
      for (const { path } of files ?? entries) validateFileTreePath(path, seen);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      throw new ArtifactEntryError(error.message, { cause: error });
    }
    if (
      !files &&
      entries.reduce((sum, f) => sum + f.size, 0) >= streamingThreshold
    )
      return (await this.streamTree(directory, entries)).treeRef;
    return this.putJson({
      kind: 'file-tree',
      files: files ?? (await loadFiles(directory, entries)),
    });
  }
  async captureIndexed(
    directory: string,
  ): Promise<{ treeRef: string; indexRef: string }> {
    const index = await this.streamTree(directory, await listFiles(directory));
    return {
      treeRef: index.treeRef,
      indexRef: await this.putJson({ kind: 'file-tree-index', ...index }),
    };
  }
  private readonly legacyTreeIndexes = new Map<string, FileTreeMember[]>();
  async scanFileTree(
    ref: string,
    reserve: (bytes: number) => void,
  ): Promise<FileTreeMember[]> {
    const cached = this.legacyTreeIndexes.get(ref);
    if (cached) return cached;
    const members = await scanFileTree(this.path(ref), ref, reserve);
    // A small per-store cache avoids scanning the same legacy archive again when switching sections.
    if (this.legacyTreeIndexes.size >= 8) {
      const oldest = this.legacyTreeIndexes.keys().next();
      if (!oldest.done) this.legacyTreeIndexes.delete(oldest.value);
    }
    this.legacyTreeIndexes.set(ref, members);
    return members;
  }
  async readFileTreeMember(
    ref: string,
    member: FileTreeMember,
    maxBytes: number,
  ): Promise<Buffer> {
    if (member.length > 4 * Math.ceil(maxBytes / 3))
      throw new Error('Archived member exceeds the dashboard size limit');
    const file = await open(this.path(ref), 'r');
    try {
      const bytes = await readMember(file, member);
      if (bytes.length > maxBytes)
        throw new Error('Archived member exceeds the dashboard size limit');
      return bytes;
    } finally {
      await file.close();
    }
  }
  async materialize(ref: string, directory: string): Promise<void> {
    const archive = this.path(ref);
    const large = (await lstat(archive)).size >= streamingThreshold;
    const files = large
      ? await scanFileTree(archive, ref, () => {}, true)
      : parseFileTree(await this.readJson(ref)).files;
    await mkdir(directory, { recursive: true });
    const stat = await lstat(directory);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      (await readdir(directory)).length
    )
      throw new Error('Artifact target must be an empty real directory');
    for (const file of files) {
      const path = inside(directory, file.path);
      await mkdir(dirname(path), { recursive: true });
      if ('base64' in file) {
        await writeFile(path, Buffer.from(file.base64, 'base64'), {
          flag: 'wx',
          mode: file.mode,
        });
      } else {
        await restoreMember(archive, path, file);
      }
      await chmod(path, file.mode);
    }
  }
}
export class FileFacts implements FactStore {
  constructor(readonly directory: string) {}
  private path(kind: string, id: string): string {
    return join(this.directory, safeId(kind), safeId(id) + '.json');
  }
  async read(kind: string, id: string): Promise<JsonObject> {
    return object(JSON.parse(await readFile(this.path(kind, id), 'utf8')));
  }
  async write(kind: string, id: string, value: JsonObject): Promise<void> {
    json(value);
    await atomic(this.path(kind, id), structuredClone(value));
  }
  /** Enumerate IDs from filenames even when individual records cannot be read. */
  experimentIds(): Promise<string[]> {
    return this.listIds('experiments');
  }
  async listIds(kind: string): Promise<string[]> {
    const directory = join(this.directory, safeId(kind));
    let names: string[];
    try {
      names = await readdir(directory);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        return [];
      throw error;
    }
    return names
      .filter((n) => n.endsWith('.json'))
      .sort()
      .map((n) => n.slice(0, -5));
  }
  async *scan(kind: string): AsyncGenerator<JsonObject> {
    for (const id of await this.listIds(kind)) yield await this.read(kind, id);
  }
  async list(kind: string): Promise<JsonObject[]> {
    return Promise.all(
      (await this.listIds(kind)).map((id) => this.read(kind, id)),
    );
  }
}
export class FileWorkspaces implements WorkspaceService {
  constructor(
    readonly directory: string,
    private readonly artifacts: ArtifactStore,
  ) {}
  async create(
    artifactRef?: string,
    parentCandidateRef?: string,
    requestedRef?: string,
  ): Promise<Workspace> {
    const ref = requestedRef ?? randomUUID();
    const location = join(this.directory, safeId(ref));
    const directory = join(location, 'files');
    const workspace = {
      ref,
      directory,
      parentCandidateRef: parentCandidateRef ?? null,
    };
    const reopen = async (): Promise<Workspace | undefined> => {
      try {
        return await this.readWorkspace(ref, {
          parentCandidateRef: workspace.parentCandidateRef,
          artifactRef: artifactRef ?? null,
        });
      } catch (error) {
        if (
          error instanceof Error &&
          'code' in error &&
          error.code === 'ENOENT'
        )
          return;
        throw error;
      }
    };
    const existing = await reopen();
    if (existing) return existing;
    await mkdir(this.directory, { recursive: true });
    const staging = await mkdtemp(join(this.directory, '.workspace-'));
    try {
      const files = join(staging, 'files');
      await mkdir(files);
      if (artifactRef) await this.artifacts.materialize(artifactRef, files);
      // Retain the input identity even when entry order or host modes change on capture.
      const materializedRef =
        requestedRef && artifactRef
          ? await this.artifacts.capture(files)
          : undefined;
      await atomic(join(staging, 'workspace.json'), {
        ...workspace,
        artifactRef: artifactRef ?? null,
        ...(materializedRef && materializedRef !== artifactRef
          ? { materializedRef }
          : {}),
      });
      try {
        await renameFileWithRetry(staging, location);
      } catch (error) {
        // Windows may report EPERM or EACCES for an existing directory.
        if (
          error instanceof Error &&
          'code' in error &&
          ['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(
            String(error.code),
          )
        ) {
          const winner = await reopen();
          if (winner) return winner;
        }
        throw error;
      }
      return workspace;
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
  read(ref: string): Promise<Workspace> {
    return this.readWorkspace(ref);
  }
  private async readWorkspace(
    ref: string,
    expected?: {
      parentCandidateRef: string | null;
      artifactRef: string | null;
    },
  ): Promise<Workspace> {
    const value = object(
      JSON.parse(
        await readFile(
          join(this.directory, safeId(ref), 'workspace.json'),
          'utf8',
        ),
      ),
    );
    const directory = string(value.directory);
    if (directory !== join(this.directory, ref, 'files'))
      throw new Error('Workspace identity mismatch');
    const stat = await lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new Error('Workspace is not a real directory');
    if (
      expected &&
      (value.parentCandidateRef !== expected.parentCandidateRef ||
        value.artifactRef !== expected.artifactRef ||
        (expected.artifactRef &&
          (await this.artifacts.capture(directory)) !==
            (value.materializedRef ?? expected.artifactRef)))
    )
      throw new Error('Workspace recovery identity mismatch');
    return {
      ref,
      directory,
      parentCandidateRef:
        typeof value.parentCandidateRef === 'string'
          ? value.parentCandidateRef
          : null,
    };
  }
  async release(ref: string): Promise<void> {
    await rm(join(this.directory, safeId(ref)), {
      recursive: true,
      force: true,
    });
  }
}
