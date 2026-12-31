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

import { cp, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { JsonObject } from '../../contracts/index.js';
import { string } from '../../shared/json.js';
import {
  CANDIDATE_TREE_FORMAT,
  canonicalCandidateTreeDigest,
} from '../shared/candidate-tree.js';

interface GymTransfer extends AsyncDisposable {
  directory: string;
  candidateDigest: string;
}

interface GymTransportOptions {
  stagingRoot?: string;
}

export async function gymTransport(
  execution: JsonObject,
  options: GymTransportOptions = {},
): Promise<GymTransfer> {
  if (
    execution.kind !== 'candidate-tree' ||
    execution.candidateFormat !== CANDIDATE_TREE_FORMAT
  )
    throw new Error(
      `Gym requires a materialized ${CANDIDATE_TREE_FORMAT} candidate tree`,
    );
  const workspace = string(execution.directory);
  const treeDigest = await canonicalCandidateTreeDigest(workspace);
  if (execution.candidateDigest !== treeDigest)
    throw new Error(
      `Candidate digest mismatch: expected=${String(execution.candidateDigest)}, actual=${treeDigest}`,
    );

  const parent = resolve(options.stagingRoot ?? dirname(workspace));
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(join(parent, 'rsi-gym-'));
  const dispose = () => rm(directory, { recursive: true, force: true });
  try {
    for (const name of (await readdir(workspace)).sort())
      await cp(join(workspace, name), join(directory, name), {
        recursive: true,
      });
    const candidateDigest = await canonicalCandidateTreeDigest(directory);
    if (candidateDigest !== treeDigest)
      throw new Error('Candidate changed while staging for Gym');
    return {
      directory,
      candidateDigest,
      [Symbol.asyncDispose]: dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
