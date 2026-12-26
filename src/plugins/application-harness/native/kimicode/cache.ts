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

import { resolve } from 'node:path';
import { object } from '../native-block.js';
import { json } from '../registry-data.js';
import { decoder } from '../registry-data.js';
import { readData } from '../files.js';
import type { DirectoryHome } from '../inventory.js';
export async function cache(target: DirectoryHome, name: string, key?: string) {
  if (!key) return;
  const index = await readData(target, 'plugins/installed.json');
  if (!index) throw new TypeError('Missing Kimi plugin registration');
  const { plugins } = json(decoder.decode(index.bytes)).data;
  const entry =
    Array.isArray(plugins) && plugins.find((v) => object(v) && v.id === key);
  const relative = 'plugins/managed/' + name;
  if (!object(entry) || entry.root !== resolve(target.home, relative)) return;
  return relative;
}
