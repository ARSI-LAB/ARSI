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

import type { JsonObject } from '../json.js';
import { object, string } from '../../shared/json.js';

export interface FileTreeFile extends JsonObject {
  path: string;
  mode: number;
  base64: string;
}

export interface FileTreeArtifact extends JsonObject {
  kind: 'file-tree';
  files: FileTreeFile[];
}

export function validateFileTreePath(path: string, seen: Set<string>): void {
  if (
    path.includes('\\') ||
    path.includes('\0') ||
    /^[A-Za-z]:/.test(path) ||
    path.split('/').some((part) => !part || part === '.' || part === '..')
  )
    throw new Error(`Invalid artifact file path: ${path}`);
  if (seen.has(path)) throw new Error(`Duplicate artifact file path: ${path}`);
  seen.add(path);
}

/** Validate the shared artifact format without reading or writing filesystem paths. */
export function parseFileTree(value: unknown): FileTreeArtifact {
  const tree = object(value, 'file tree');
  if (tree.kind !== 'file-tree' || !Array.isArray(tree.files))
    throw new Error('Expected file tree');
  const seen = new Set<string>();
  const files = tree.files.map((raw): FileTreeFile => {
    const file = object(raw, 'file tree entry');
    const path = string(file.path, 'file path');
    validateFileTreePath(path, seen);
    const mode = file.mode;
    if (
      typeof mode !== 'number' ||
      !Number.isInteger(mode) ||
      mode < 0 ||
      mode > 0o777
    )
      throw new Error(`Invalid artifact file mode: ${path}`);
    const base64 = file.base64;
    if (
      typeof base64 !== 'string' ||
      Buffer.from(base64, 'base64').toString('base64') !== base64
    )
      throw new Error(`Invalid artifact file bytes: ${path}`);
    return { path, mode, base64 };
  });
  return { kind: 'file-tree', files };
}
