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

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { hermesStates, switchHermes } from './plugins.js';
async function identify(stdout: string, executable: string) {
  if (!/^Hermes Agent vunknown\b/imu.test(stdout)) return;
  // A release date after vunknown does not identify the installed version.
  const digest = createHash('sha256')
    .update(await realpath(executable))
    .update('\0');
  for await (const part of createReadStream(executable)) digest.update(part);
  return 'unknown-' + digest.digest('hex');
}

import type { Installation } from '../adapter.js';
export const profile: Installation = {
  identify,
  switches: { states: hermesStates, set: switchHermes },
  home: '.hermes',
  env: 'HERMES_HOME',
  cli: 'hermes',
  directories: { skills: 'skills', plugins: 'plugins' },
  files: {},
};
