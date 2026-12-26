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

import { namePattern } from '../registry-data.js';
import { decoder } from '../registry-data.js';
import { readData } from '../files.js';
import type { DirectoryHome } from '../inventory.js';
export async function cache(target: DirectoryHome, name: string, key?: string) {
  const market = key?.split('@')[1];
  if (!market) return;
  const root = 'plugins/cache/' + market + '/' + name;
  const active = await readData(target, root + '/.active-version');
  if (!active) return;
  const version = decoder.decode(active.bytes).trim();
  if (!namePattern.test(version))
    throw new TypeError('Invalid active plugin version');
  const relative = root + '/' + version;
  return relative;
}
