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

import { switches } from './activation.js';
import type { FileTreeFile } from '../../contracts/index.js';
import { changedFilePaths, filesByPath } from '../../shared/file-tree-diff.js';

// Compare the two immutable trees instead of trusting a worker-supplied origin.
// Paths are relative to the exported resources, including in joint projects.
export function resourceChanges(
  before: FileTreeFile[],
  after: FileTreeFile[],
  project: boolean,
  authored: boolean,
) {
  const view = (files: FileTreeFile[]) =>
    filesByPath(
      project
        ? files
            .filter((file) => file.path.startsWith('resources/'))
            .map((file) => ({ ...file, path: file.path.slice(10) }))
        : files,
    );
  const prior = view(before),
    next = view(after);
  const result = [];
  for (const path of changedFilePaths(prior, next)) {
    if (path === 'activation.json') {
      result.push(...switches(prior.get(path)?.base64, next.get(path)?.base64));
      continue;
    }
    const created = !prior.has(path);
    result.push({
      path,
      operation: created ? 'create' : !next.has(path) ? 'delete' : 'modify',
      origin: created
        ? authored
          ? 'arsi-authored'
          : 'candidate-created'
        : 'user-provided',
    });
  }
  return result;
}
