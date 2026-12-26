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

import { readFile, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { WatchdogConfig } from '../../contracts/recipe.js';

export async function readWatchdogPrompt(
  recipePath: string,
  config: WatchdogConfig | false,
): Promise<string> {
  if (!config || !config.promptFile) return '';
  const path = resolve(dirname(recipePath), config.promptFile);
  try {
    if (!(await stat(path)).isFile()) throw new Error('Expected a file');
    return await readFile(path, 'utf8');
  } catch (cause) {
    throw new Error(`watchdog.promptFile: cannot read file ${path}`, { cause });
  }
}
