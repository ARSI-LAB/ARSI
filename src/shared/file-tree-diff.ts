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

import type { FileTreeFile } from '../contracts/models/file-tree.js';

export function filesByPath(files: FileTreeFile[]): Map<string, FileTreeFile> {
  return new Map(files.map((file) => [file.path, file]));
}

export function* changedFilePaths(
  before: ReadonlyMap<string, FileTreeFile>,
  after: ReadonlyMap<string, FileTreeFile>,
): Generator<string> {
  for (const path of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const previous = before.get(path);
    const next = after.get(path);
    if (previous?.base64 !== next?.base64 || previous?.mode !== next?.mode)
      yield path;
  }
}
