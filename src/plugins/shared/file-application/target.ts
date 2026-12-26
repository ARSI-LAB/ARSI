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

import { OperationRejectedError } from '../../../contracts/index.js';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join, matchesGlob, posix } from 'node:path';
import type { JsonObject, JsonValue } from '../../../contracts/index.js';
import { object, string, strings, unknownKeys } from '../../../shared/json.js';

export interface TreeFile {
  content: string;
  mode: number;
}
export type FileTree = Record<string, TreeFile>;
type Change = 'create' | 'modify' | 'delete';
export interface TargetEntry {
  path: string;
  kind: 'file' | 'directory';
  description: string;
  changes: Change[];
  include: string[];
  minBytes: number;
  maxBytes?: number;
}
export interface Target {
  id: string;
  entries: TargetEntry[];
  protected: string[];
  maxChangedFiles?: number;
  maxChangedBytes?: number;
}
export interface ChangedFile {
  path: string;
  change: Change;
  before: string | null;
  after: string | null;
}

export function safePath(value: unknown): string {
  const path = string(value, 'path');
  if (
    path.includes('\\') ||
    path.includes('\0') ||
    path.startsWith('/') ||
    path.split('/').includes('..') ||
    posix.normalize(path) !== path ||
    path === '.'
  )
    throw new Error(`path must be normalized and relative: ${path}`);
  return path;
}
export function literalPathPattern(path: string): string {
  // Node expands braces before parsing character classes, even in `[{]a,b[}]`.
  // Complement ranges represent braces exactly without triggering expansion;
  // backslash escapes cannot be used because Windows normalizes them as separators.
  return path.replace(/[*?[\]{}()+@]/g, (character) =>
    character === '{'
      ? '[^\u0000-z|-\uffff]'
      : character === '}'
        ? '[^\u0000-|~-\uffff]'
        : `[${character}]`,
  );
}

function integer(
  value: JsonValue | undefined,
  label: string,
): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error(`${label}: expected non-negative integer`);
  return value;
}
export function parseTarget(value: unknown): Target {
  const raw = object(value, 'target');
  unknownKeys(
    raw,
    [
      'schemaVersion',
      'id',
      'description',
      'entries',
      'protected',
      'constraints',
    ],
    'target',
  );
  if (raw.schemaVersion !== 'rsi.target/v1')
    throw new Error('target.schemaVersion must be rsi.target/v1');
  if (!Array.isArray(raw.entries) || !raw.entries.length)
    throw new Error('target.entries must not be empty');
  const entries = raw.entries.map((item): TargetEntry => {
    const entry = object(item, 'target.entries');
    unknownKeys(
      entry,
      ['path', 'kind', 'description', 'changes', 'include', 'content'],
      'target.entry',
    );
    if (entry.kind !== 'file' && entry.kind !== 'directory')
      throw new Error('target.entry.kind must be file or directory');
    const changes = strings(entry.changes, 'target.entry.changes');
    if (
      !changes.length ||
      new Set(changes).size !== changes.length ||
      changes.some((c) => !['create', 'modify', 'delete'].includes(c))
    )
      throw new Error('target.entry.changes is invalid');
    const content = entry.content === undefined ? {} : object(entry.content);
    unknownKeys(
      content,
      ['encoding', 'minBytes', 'maxBytes'],
      'target.content',
    );
    if (content.encoding !== undefined && content.encoding !== 'utf-8')
      throw new Error('target.content.encoding must be utf-8');
    const minBytes = integer(content.minBytes, 'minBytes') ?? 0;
    const maxBytes = integer(content.maxBytes, 'maxBytes');
    if (maxBytes !== undefined && minBytes > maxBytes)
      throw new Error('minBytes exceeds maxBytes');
    return {
      path: safePath(entry.path),
      kind: entry.kind,
      description: string(entry.description, 'target.entry.description'),
      changes: changes as Change[],
      include: entry.include === undefined ? ['**/*'] : strings(entry.include),
      minBytes,
      ...(maxBytes === undefined ? {} : { maxBytes }),
    };
  });
  if (new Set(entries.map((e) => e.path)).size !== entries.length)
    throw new Error('target.entries contains duplicate paths');
  const constraints =
    raw.constraints === undefined ? {} : object(raw.constraints);
  unknownKeys(
    constraints,
    ['maxChangedFiles', 'maxChangedBytes'],
    'target.constraints',
  );
  const maxChangedFiles = integer(
    constraints.maxChangedFiles,
    'maxChangedFiles',
  );
  const maxChangedBytes = integer(
    constraints.maxChangedBytes,
    'maxChangedBytes',
  );
  return {
    id: string(raw.id, 'target.id'),
    entries,
    protected: raw.protected === undefined ? [] : strings(raw.protected),
    ...(maxChangedFiles === undefined ? {} : { maxChangedFiles }),
    ...(maxChangedBytes === undefined ? {} : { maxChangedBytes }),
  };
}
export async function scanTree(directory: string): Promise<FileTree> {
  const files: FileTree = Object.create(null);
  async function visit(relative: string): Promise<void> {
    for (const name of (await readdir(join(directory, relative))).sort()) {
      const path = relative ? `${relative}/${name}` : name;
      safePath(path);
      const absolute = join(directory, path),
        stat = await lstat(absolute);
      if (stat.isSymbolicLink())
        throw new Error(`symbolic links are not allowed: ${path}`);
      if (stat.isDirectory()) await visit(path);
      else if (stat.isFile())
        files[path] = {
          content: (await readFile(absolute)).toString('base64'),
          mode: stat.mode & 0o777,
        };
      else throw new Error(`special file is not allowed: ${path}`);
    }
  }
  await visit('');
  return files;
}

export function targetEntry(
  target: Target,
  path: string,
): TargetEntry | undefined {
  return target.entries.find((entry) =>
    entry.kind === 'file'
      ? entry.path === path
      : path.startsWith(`${entry.path}/`) &&
        entry.include.some((pattern) =>
          matchesGlob(path.slice(entry.path.length + 1), pattern),
        ),
  );
}

export function canModifyTargetFile(target: Target, path: string): boolean {
  return (
    !target.protected.some((pattern) => matchesGlob(path, pattern)) &&
    (targetEntry(target, path)?.changes.includes('modify') ?? false)
  );
}
// Check net authorization, keeping byte and file budgets per proposal.
export function checkBaselineChanges(
  before: FileTree,
  after: FileTree,
  target: Target,
) {
  const { entries, id, protected: locked } = target;
  return checkTarget(before, after, { entries, id, protected: locked });
}

export function checkTarget(
  before: FileTree,
  after: FileTree,
  target: Target,
  constraints: JsonObject = {},
): ChangedFile[] {
  unknownKeys(
    constraints,
    [
      'allowedPaths',
      'maxChangedFiles',
      'maxChangedBytes',
      'maxChangedSubtrees',
    ],
    'editConstraints',
  );
  const allowed =
    constraints.allowedPaths === undefined
      ? null
      : strings(constraints.allowedPaths);
  const changes: ChangedFile[] = [];
  let bytes = 0;
  const roots = new Set<string>();
  for (const path of [
    ...new Set([...Object.keys(before), ...Object.keys(after)]),
  ].sort()) {
    const previous = before[path],
      next = after[path];
    if (previous?.content === next?.content && previous?.mode === next?.mode)
      continue;
    const change: Change =
      previous === undefined
        ? 'create'
        : next === undefined
          ? 'delete'
          : 'modify';
    if (target.protected.some((pattern) => matchesGlob(path, pattern)))
      throw new OperationRejectedError(`protected path: ${path}`);
    const entry = targetEntry(target, path);
    if (!entry || !entry.changes.includes(change))
      throw new OperationRejectedError(
        `change is not authorized: ${change} ${path}`,
      );
    if (allowed && !allowed.some((pattern) => matchesGlob(path, pattern)))
      throw new OperationRejectedError(
        `editConstraints does not authorize ${path}`,
      );
    if (next) {
      const content = Buffer.from(next.content, 'base64');
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(content);
      } catch (cause) {
        throw new OperationRejectedError(
          `Invalid UTF-8 candidate file: ${path}`,
          { cause },
        );
      }
      if (
        content.length < entry.minBytes ||
        (entry.maxBytes !== undefined && content.length > entry.maxBytes)
      )
        throw new OperationRejectedError(
          `content size outside bounds: ${path}`,
        );
      bytes += content.length;
    } else bytes += Buffer.from(previous.content, 'base64').length;
    roots.add(entry.path);
    changes.push({
      path,
      change,
      before: previous?.content ?? null,
      after: next?.content ?? null,
    });
  }
  const maxChangedFiles = integer(
    constraints.maxChangedFiles,
    'maxChangedFiles',
  );
  if (
    (target.maxChangedFiles !== undefined &&
      changes.length > target.maxChangedFiles) ||
    (maxChangedFiles !== undefined && changes.length > maxChangedFiles)
  )
    throw new OperationRejectedError('maxChangedFiles exceeded');
  const maxChangedBytes = integer(
    constraints.maxChangedBytes,
    'maxChangedBytes',
  );
  if (
    (target.maxChangedBytes !== undefined && bytes > target.maxChangedBytes) ||
    (maxChangedBytes !== undefined && bytes > maxChangedBytes)
  )
    throw new OperationRejectedError('maxChangedBytes exceeded');
  const maxChangedSubtrees = integer(
    constraints.maxChangedSubtrees,
    'maxChangedSubtrees',
  );
  if (maxChangedSubtrees !== undefined && roots.size > maxChangedSubtrees)
    throw new OperationRejectedError('maxChangedSubtrees exceeded');
  return changes;
}
