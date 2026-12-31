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
  parseFileTree,
  type FileTreeFile,
  type RuntimeContext,
} from '../../../contracts/index.js';
import { filesByPath } from '../../../shared/file-tree-diff.js';
import { canonical } from '../../../shared/json.js';
import { normalizeFileTreeModes } from '../../../shared/file-tree-modes.js';

export const normalizeAgentFileTree = normalizeFileTreeModes;

/**
 * Agent workspaces can sit on filesystems (notably WSL DrvFS) that ignore
 * chmod and normalize captured files to 0777. Resource edits are content-only,
 * so retain parent modes and use a stable non-executable mode for new files.
 */
export async function normalizeAgentArtifact(
  context: RuntimeContext,
  parentRef: string | null,
  artifactRef: string,
): Promise<string> {
  const after = parseFileTree(await context.artifacts.readJson(artifactRef));
  const before = parentRef
    ? filesByPath(
        parseFileTree(await context.artifacts.readJson(parentRef)).files,
      )
    : new Map<string, FileTreeFile>();
  const normalized = normalizeAgentFileTree(before, after);
  return canonical(normalized) === canonical(after)
    ? artifactRef
    : context.artifacts.putJson(normalized);
}
