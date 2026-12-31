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

import { createHash } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const CANDIDATE_TREE_FORMAT = 'candidate-tree/v1' as const;
export const CANONICAL_TREE_DIGEST = 'canonical-tree-sha256/v1' as const;
export type CandidateTreeFormat = typeof CANDIDATE_TREE_FORMAT;

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const DIGEST = /^sha256:[0-9a-f]{64}$/u;
const MAX_DEPTH = 32;
const MAX_FILES = 4096;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_BYTES = 128 * 1024 * 1024;

type FileEntry = { relative: string; path: string; size: number };

export interface CandidateTreeFile {
  path: string;
  content: Buffer;
}

export interface CandidateTreeSnapshot {
  digest: string;
  files: readonly CandidateTreeFile[];
}

function validateExpectedDigest(expected: string | undefined): void {
  if (expected !== undefined && !DIGEST.test(expected))
    throw new TypeError('Candidate digest must use sha256:<64 lowercase hex>');
}

async function collectCandidateFiles(
  root: string,
  signal?: AbortSignal,
): Promise<FileEntry[]> {
  signal?.throwIfAborted();
  const rootStat = await lstat(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink())
    throw new TypeError('Candidate tree root must be an ordinary directory');

  const files: FileEntry[] = [];
  let total = 0;

  async function walk(relativeDirectory: string, depth: number): Promise<void> {
    signal?.throwIfAborted();
    const directory = relativeDirectory ? join(root, relativeDirectory) : root;
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) =>
      Buffer.compare(
        Buffer.from(left.name, 'utf8'),
        Buffer.from(right.name, 'utf8'),
      ),
    );

    for (const entry of entries) {
      const name = entry.name;
      if (!SEGMENT.test(name))
        throw new TypeError(`Invalid candidate tree name: ${name}`);
      const relative = relativeDirectory
        ? `${relativeDirectory}/${name}`
        : name;
      const path = join(directory, name);
      const stat = await lstat(path);
      if (stat.isSymbolicLink())
        throw new TypeError(
          `Candidate tree entry must not be a link: ${relative}`,
        );
      if (stat.isDirectory()) {
        if (depth + 1 > MAX_DEPTH)
          throw new TypeError(`Candidate tree is too deep: ${relative}`);
        await walk(relative, depth + 1);
        continue;
      }
      if (!stat.isFile() || stat.nlink !== 1)
        throw new TypeError(
          `Candidate tree entry must be a regular file: ${relative}`,
        );
      if (stat.size > MAX_FILE_BYTES)
        throw new TypeError(`Invalid candidate tree file size: ${relative}`);
      files.push({ relative, path, size: stat.size });
      total += stat.size;
      if (files.length > MAX_FILES || total > MAX_TOTAL_BYTES)
        throw new TypeError('Candidate tree is too large');
    }
  }

  await walk('', 0);
  if (!files.length) throw new TypeError('Candidate tree is empty');
  files.sort((left, right) =>
    Buffer.compare(
      Buffer.from(left.relative, 'utf8'),
      Buffer.from(right.relative, 'utf8'),
    ),
  );
  return files;
}

function updateDigest(
  hash: ReturnType<typeof createHash>,
  relative: string,
  content: Buffer,
): void {
  const length = Buffer.alloc(8);
  length.writeBigUInt64BE(BigInt(content.length));
  hash.update(relative, 'utf8');
  hash.update(Buffer.from([0]));
  hash.update(length);
  hash.update(Buffer.from([0]));
  hash.update(content);
  hash.update(Buffer.from([0]));
}

function verifyExpectedDigest(
  digest: string,
  expected: string | undefined,
): void {
  if (expected !== undefined && expected !== digest)
    throw new TypeError(
      `Candidate tree digest changed: expected=${expected}, actual=${digest}`,
    );
}

export async function canonicalCandidateTreeDigest(
  root: string,
  expected?: string,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  validateExpectedDigest(expected);
  const files = await collectCandidateFiles(root, signal);

  const hash = createHash('sha256');
  for (const file of files) {
    signal?.throwIfAborted();
    const content = await readFile(file.path, { signal });
    if (content.length !== file.size)
      throw new TypeError(
        `Candidate tree changed while reading: ${file.relative}`,
      );
    updateDigest(hash, file.relative, content);
  }

  const digest = `sha256:${hash.digest('hex')}`;
  verifyExpectedDigest(digest, expected);
  return digest;
}

export async function readCandidateTree(
  root: string,
  expected?: string,
  signal?: AbortSignal,
): Promise<CandidateTreeSnapshot> {
  signal?.throwIfAborted();
  validateExpectedDigest(expected);
  const files = await collectCandidateFiles(root, signal);
  const hash = createHash('sha256');
  const contents: CandidateTreeFile[] = [];
  for (const file of files) {
    signal?.throwIfAborted();
    const content = await readFile(file.path, { signal });
    if (content.length !== file.size)
      throw new TypeError(
        `Candidate tree changed while reading: ${file.relative}`,
      );
    updateDigest(hash, file.relative, content);
    contents.push({ path: file.relative, content });
  }
  const digest = `sha256:${hash.digest('hex')}`;
  verifyExpectedDigest(digest, expected);
  return { digest, files: contents };
}
