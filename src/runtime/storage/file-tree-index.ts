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
import { open, type FileHandle } from 'node:fs/promises';
import { parseFileTree } from '../../contracts/index.js';
import { object } from '../../shared/json.js';

// FileArtifacts writes canonical JSON (sorted keys). Offsets are bytes into the
// unchanged artifact, so an index never duplicates an archived report.

const memberPrefix = '"base64":"';
export interface FileTreeMember {
  path: string;
  offset: number;
  length: number;
  sha256: string;
}
export function storedMembers(raw: unknown, treeRef: string): FileTreeMember[] {
  const index = object(raw);
  if (
    index.kind !== 'file-tree-index' ||
    index.treeRef !== treeRef ||
    !Array.isArray(index.entries) ||
    index.entries.length > 4096
  )
    throw new Error('Invalid archived file index');
  return index.entries.map((value) => {
    const { path, offset, length, sha256 } = object(value);
    if (
      typeof path !== 'string' ||
      typeof offset !== 'number' ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      typeof length !== 'number' ||
      !Number.isSafeInteger(length) ||
      length < 0 ||
      length % 4 !== 0 ||
      typeof sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(sha256)
    )
      throw new Error('Invalid archived member');
    return { path, offset, length, sha256 };
  });
}

// Older measurements have no companion index. Verify the canonical archive in
// chunks, retaining only the JSON metadata and the digest of each encoded value.
export async function scanFileTree(
  path: string,
  treeRef: string,
  reserve: (bytes: number) => void,
  restoring = false,
): Promise<(FileTreeMember & { mode: number })[]> {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    reserve(size);
    const hash = createHash('sha256');
    const metadata: Buffer[] = [];
    const members: Omit<FileTreeMember, 'path'>[] = [];
    const prefix = Buffer.from(memberPrefix);
    let metadataBytes = 0,
      position = 0,
      start = 0;
    let memberHash: ReturnType<typeof createHash> | undefined;
    let carry = Buffer.alloc(0);
    // Track JSON containers only in metadata. The encoded bodies can span
    // hundreds of MiB and are hashed directly without walking individual bytes.
    let depth = 0,
      quoted = false,
      escaped = false;
    function keep(bytes: Buffer): void {
      for (const byte of bytes) {
        if (escaped) escaped = false;
        else if (quoted && byte === 92) escaped = true;
        else if (byte === 34) quoted = !quoted;
        else if (!quoted) {
          if (byte === 123 || byte === 91) depth++;
          if (byte === 125 || byte === 93) depth--;
        }
      }
      metadataBytes += bytes.length;
      if (!restoring && metadataBytes > 1024 * 1024)
        throw new Error('Archive metadata exceeds the dashboard size limit');
      if (bytes.length) metadata.push(Buffer.from(bytes));
    }
    for await (const chunk of file.createReadStream({
      autoClose: false,
      end: Math.max(0, size - 1),
    })) {
      const bytes: Buffer = chunk;
      hash.update(bytes);
      const data = carry.length ? Buffer.concat([carry, bytes]) : bytes;
      const base = position - carry.length;
      position += bytes.length;
      carry = Buffer.alloc(0);
      let cursor = 0;
      while (cursor < data.length) {
        if (memberHash) {
          const end = data.indexOf(34, cursor);
          memberHash.update(
            data.subarray(cursor, end === -1 ? data.length : end),
          );
          if (end === -1) break;
          members.push({
            offset: start,
            length: base + end - start,
            sha256: memberHash.digest('hex'),
          });
          if (!restoring && members.length > 4096)
            throw new Error(
              'Archive member count exceeds the dashboard size limit',
            );
          memberHash = undefined;
          cursor = end;
        } else {
          const next = data.indexOf(prefix, cursor);
          if (next === -1) {
            const end = Math.max(cursor, data.length - prefix.length + 1);
            keep(data.subarray(cursor, end));
            carry = Buffer.from(data.subarray(end));
            break;
          }
          keep(data.subarray(cursor, next));
          cursor = next + prefix.length;
          // Only file-level fields can supply a member. Ignore nested extension
          // values, which can contain arbitrary escaped JSON strings.
          if (depth !== 3 || quoted) {
            keep(data.subarray(next, cursor));
            continue;
          }
          // Tag the value so parsing the root files array selects the right offset.
          keep(data.subarray(next, cursor));
          keep(Buffer.from(String(members.length)));
          start = base + cursor;
          memberHash = createHash('sha256');
        }
      }
    }
    keep(carry);
    if (memberHash || 'artifact:' + hash.digest('hex') !== treeRef)
      throw new Error('Archive digest mismatch');
    const tree = object(JSON.parse(Buffer.concat(metadata).toString('utf8')));
    if (!Array.isArray(tree.files)) throw new Error('Invalid archive');
    const selected = tree.files.map((entry) => {
      const file = object(entry);
      const member =
        typeof file.base64 === 'string'
          ? members[Number(file.base64)]
          : undefined;
      if (!member || member.length % 4)
        throw new Error('Invalid archived member');
      file.base64 = '';
      return member;
    });
    return parseFileTree(tree).files.map(({ path, mode }, i) => ({
      path,
      mode,
      ...selected[i]!,
    }));
  } finally {
    await file.close();
  }
}

async function readEncoded(
  file: FileHandle,
  start: number,
  size: number,
): Promise<Buffer> {
  const encoded = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await file.read(
      encoded,
      offset,
      size - offset,
      start + offset,
    );
    if (!bytesRead) throw new Error('Incomplete archived member');
    offset += bytesRead;
  }
  return encoded;
}

export async function restoreMember(
  archive: string,
  path: string,
  member: FileTreeMember & { mode: number },
): Promise<void> {
  await using input = await open(archive, 'r');
  await using output = await open(path, 'wx', member.mode);
  const hash = createHash('sha256');
  const chunk = 256 * 1024;
  for (let position = 0; position < member.length; position += chunk) {
    const size = Math.min(chunk, member.length - position);
    const encoded = await readEncoded(input, member.offset + position, size);
    hash.update(encoded);
    const text = encoded.toString('latin1');
    const decoded = Buffer.from(text, 'base64');
    if (
      decoded.toString('base64') !== text ||
      (position + size < member.length && text.endsWith('='))
    )
      throw new Error('Invalid artifact file bytes');
    await output.writeFile(decoded);
  }
  if (hash.digest('hex') !== member.sha256)
    throw new Error('Archived member checksum mismatch');
}

export async function readMember(
  file: FileHandle,
  member: FileTreeMember,
): Promise<Buffer> {
  const encoded = await readEncoded(file, member.offset, member.length);
  if (createHash('sha256').update(encoded).digest('hex') !== member.sha256)
    throw new Error('Archived member checksum mismatch');
  return Buffer.from(encoded.toString('ascii'), 'base64');
}
