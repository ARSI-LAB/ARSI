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

import { cp, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { JsonObject } from '../../contracts/index.js';
import { string } from '../../shared/json.js';

// The remote Gym adapter accepts DSH plugins only. Its temporary envelope
// must never be written into the candidate, the active SDK cache or an export.
export async function gymTransport(execution: JsonObject) {
  if (execution.root !== 'resources' || execution.harness !== 'dsh')
    throw new Error('Gym requires DSH plugin resources');
  const workspace = string(execution.directory);
  const active = string(execution.activeResources ?? workspace);
  const artifact = string(execution.artifactDigest);
  if (!/^artifact:[0-9a-f]{64}$/.test(artifact))
    throw new Error('Invalid candidate digest');
  if (
    execution.resourceDigest === null ||
    (await readdir(active)).some((name) => name !== 'plugins')
  )
    throw new Error('Gym requires only active DSH plugins');
  const entries = await readdir(join(active, 'plugins'), {
    withFileTypes: true,
  });
  const names = entries
    .map((entry) => {
      if (!entry.isDirectory() || !/^[a-z0-9][a-z0-9._-]*$/iu.test(entry.name))
        throw new Error('Invalid Gym plugin directory');
      return entry.name;
    })
    .sort();
  if (!names.length) throw new Error('Missing DSH plugins');
  const candidateKind = 'dsh-agent-bundle';
  const envelope = {
    kind: candidateKind,
    plugins: names.map((name) => ({ path: 'plugins/' + name })),
  };
  const directory = await mkdtemp(join(workspace, 'gym-'));
  const dispose = () => rm(directory, { recursive: true, force: true });
  try {
    await cp(join(active, 'plugins'), join(directory, 'plugins'), {
      recursive: true,
    });
    await writeFile(
      join(directory, 'bundle.yaml'),
      JSON.stringify(envelope) + '\n',
      {
        flag: 'wx',
        mode: 0o600,
      },
    );
    return {
      directory,
      candidateDigest: artifact.replace(/^artifact:/, 'sha256:'),
      candidateKind,
      [Symbol.asyncDispose]: dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
