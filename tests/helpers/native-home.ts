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

import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';

// Independent of the registry so removing an adapter cannot silently skip its tests.
export const directorySolvers = [
  'claudecode',
  'codebuddy',
  'custom',
  'deepagents',
  'dsh',
  'hermes',
  'jiuwenswarm',
  'kimicode',
  'minimaxcode',
  'opencode',
  'pi',
  'qwencode',
  'simpleagent',
  'trae',
  'zcode',
];

export async function temporaryRoot(t?: TestContext): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'arsi-home-')));
  t?.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

export async function nativeHome(t?: TestContext): Promise<{
  root: string;
  home: string;
  baseline: string;
  candidate: string;
}> {
  const root = await temporaryRoot(t);
  return {
    root,
    home: join(root, 'home'),
    baseline: join(root, 'baseline'),
    candidate: join(root, 'candidate'),
  };
}

export async function put(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
}
