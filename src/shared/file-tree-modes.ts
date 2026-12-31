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

import type { FileTreeArtifact, FileTreeFile } from '../contracts/index.js';

export const DEFAULT_RESOURCE_MODE =
  process.platform === 'win32' ? 0o666 : 0o644;

export function normalizeContentFileMode(mode: number): number {
  if (!Number.isFinite(mode) || mode === 0) return DEFAULT_RESOURCE_MODE;
  return (mode & 0o111) === 0 ? mode : DEFAULT_RESOURCE_MODE;
}

/** Resource edits are content-only; preserve parent modes and keep new files non-executable. */
export function normalizeFileTreeModes(
  before: ReadonlyMap<string, FileTreeFile>,
  after: FileTreeArtifact,
  options: { stripExecutable?: boolean } = {},
): FileTreeArtifact {
  return {
    kind: 'file-tree',
    files: after.files.map((file) => ({
      ...file,
      mode: options.stripExecutable
        ? normalizeContentFileMode(
            before.get(file.path)?.mode ?? DEFAULT_RESOURCE_MODE,
          )
        : (before.get(file.path)?.mode ?? DEFAULT_RESOURCE_MODE),
    })),
  };
}
