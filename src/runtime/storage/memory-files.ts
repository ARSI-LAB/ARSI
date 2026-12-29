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

import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { lock } from 'proper-lockfile';
import type { JsonObject } from '../../contracts/json.js';
import { object } from '../../shared/json.js';
import { absent } from './history.js';

export async function readRecord(
  path: string,
): Promise<JsonObject | undefined> {
  try {
    return object(JSON.parse(await readFile(path, 'utf8')), path);
  } catch (error) {
    if (!absent(error)) throw error;
  }
}

/** Serialize ID allocation and pointer replacement with the supervisor and other experiments. */
export async function memoryLock<T>(
  directory: string,
  work: (assertOwned: () => void) => Promise<T>,
): Promise<T> {
  await mkdir(directory, { recursive: true });
  let compromised: Error | undefined;
  const release = await lock(join(directory, '.publish'), {
    realpath: false,
    stale: 30000,
    retries: { retries: 120, minTimeout: 15, maxTimeout: 100 },
    onCompromised(error) {
      compromised = error;
    },
  });
  try {
    return await work(() => {
      if (compromised) throw compromised;
    });
  } finally {
    await release();
  }
}
