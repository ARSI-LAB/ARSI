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

import { solverResourceFormat, readSkillSnapshot } from 'arsi-evaluator';
import { join, dirname } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';

export { readSkillSnapshot };
export type ResourceFile = solverResourceFormat.ResourceFile;
export type SkillSnapshot = solverResourceFormat.SkillSnapshot;
export const {
  resourceLocation,
  agentSettings,
  codexSettings,
  codexTable,
  pluginId,
  serverSettings,
  snapshotFiles,
  validateSnapshot,
  parseResourceServers,
  parseDshFields,
  defaultResourceFiles,
  collectFiles,
  safePart,
} = solverResourceFormat;

export async function saveFile(root: string, file: ResourceFile) {
  const dest = join(root, ...file.path.split('/').map(safePart));
  await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
  await writeFile(dest, Buffer.from(file.data, 'base64'), {
    flag: 'wx',
    mode: file.executable ? 0o700 : 0o600,
  });
}
