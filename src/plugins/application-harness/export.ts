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
  type JsonObject,
} from '../../contracts/index.js';
import { string } from '../../shared/json.js';
import { exportResources } from './resources.js';
import { resourceChanges } from './provenance.js';
import { deliverSource } from './source-delivery.js';
import type { DirectoryResourceContract } from './directory-contract.js';

export async function exportCandidate({
  store,
  root,
  artifact,
  initial,
  original,
  config,
  runtime,
  authored,
}: {
  store: ArtifactStore;
  root: string;
  artifact: string;
  initial: string;
  original: ReturnType<typeof parseFileTree>;
  config: JsonObject;
  runtime: JsonObject;
  authored: boolean;
}) {
  const files = parseFileTree(await store.readJson(artifact));
  const {
    root: kind = 'resources',
    harness,
    resourceContract,
    resourceCommits,
  } = config;
  const contract = resourceContract as DirectoryResourceContract | undefined;
  const named = harness ? string(harness) : undefined;
  const project = kind === 'project';
  const source = kind === 'source' || project;
  let resourceDigest: string | null = null;
  if (source) {
    if (project) {
      for (const prefix of ['source', 'resources']) {
        const subset = files.files
          .filter((f) => f.path.startsWith(prefix + '/'))
          .map((f) => ({ ...f, path: f.path.slice(prefix.length + 1) }));
        if (!subset.length) {
          if (prefix === 'source') throw new Error('Missing project source');
          continue;
        }
        const dir = join(root, prefix);
        await store.materialize(
          await store.putJson({ kind: 'file-tree', files: subset }),
          dir,
        );
        if (prefix === 'resources') {
          resourceDigest = await exportResources(dir, named, contract);
        }
      }
    } else await store.materialize(artifact, join(root, 'source'));
  } else if (files.files.length) {
    const path = join(root, 'resources');
    await store.materialize(artifact, path);
    resourceDigest = await exportResources(path, named, contract);
  }

  const execution = {
    root: kind,
    directory: project ? root : join(root, source ? 'source' : 'resources'),
    resourceDigest,
    ...(named ? { harness: named } : {}),
    ...(contract ? { resourceContract: contract } : {}),
  };
  return {
    execution,
    receipt: {
      ...(source
        ? {
            source: await deliverSource(
              root,
              initial,
              original.files,
              files.files,
              project,
              runtime,
            ),
          }
        : {}),
      ...(!source || project
        ? {
            resourceChanges: resourceChanges(
              original.files,
              files.files,
              project,
              authored,
            ),
          }
        : {}),

      ...(resourceCommits ? { resourceCommits } : {}),
      resourceDigest,
    },
  };
}
