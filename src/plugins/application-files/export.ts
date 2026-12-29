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

import { join } from 'node:path';
import {
  parseFileTree,
  type ArtifactStore,
  type FileTreeFile,
} from '../../contracts/index.js';
import { changedFilePaths, filesByPath } from '../../shared/file-tree-diff.js';
import {
  CANDIDATE_TREE_FORMAT,
  canonicalCandidateTreeDigest,
} from '../shared/candidate-tree.js';

function treeChanges(
  before: FileTreeFile[],
  after: FileTreeFile[],
  authored: boolean,
) {
  const prior = filesByPath(before);
  const next = filesByPath(after);
  return [...changedFilePaths(prior, next)].map((path) => {
    const created = !prior.has(path);
    return {
      path,
      operation: created ? 'create' : !next.has(path) ? 'delete' : 'modify',
      origin: created
        ? authored
          ? 'arsi-authored'
          : 'candidate-created'
        : 'user-provided',
    };
  });
}

export async function exportCandidateTree({
  store,
  root,
  artifact,
  original,
  authored,
}: {
  store: ArtifactStore;
  root: string;
  artifact: string;
  original: FileTreeFile[];
  authored: boolean;
}) {
  const files = parseFileTree(await store.readJson(artifact));
  const directory = join(root, 'candidate');
  if (files.files.length) await store.materialize(artifact, directory);
  const candidateDigest = await canonicalCandidateTreeDigest(directory);
  return {
    execution: {
      kind: 'candidate-tree',
      candidateFormat: CANDIDATE_TREE_FORMAT,
      directory,
      candidateDigest,
    },
    receipt: {
      candidateFormat: CANDIDATE_TREE_FORMAT,
      fileChanges: treeChanges(original, files.files, authored),
      candidateDigest,
    },
  };
}
