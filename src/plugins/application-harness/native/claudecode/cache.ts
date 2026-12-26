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
import { json, namePattern, group } from '../registry-data.js';
import { decoder } from '../registry-data.js';
import { readData } from '../files.js';
import type { DirectoryHome } from '../inventory.js';
export async function cache(target: DirectoryHome, name: string, key?: string) {
  const id = 'plugins/' + name;
  const installed = await readData(target, 'plugins/installed_plugins.json');
  if (!installed) return;
  const { data } = json(decoder.decode(installed.bytes));
  if (data.version !== 2)
    throw new TypeError('Unsupported installed plugin index');
  const registrations = Object.entries(group(data, 'plugins')).filter(
    ([k]) => k.split('@')[0] === name,
  );
  if (!registrations.length) return;
  const [[registered, scopes]] = registrations;
  const [, market, ...extra] = registered.split('@');
  if (
    registrations.length !== 1 ||
    !market ||
    extra.length ||
    !namePattern.test(market) ||
    (key !== undefined && registered !== key) ||
    !Array.isArray(scopes)
  )
    throw new TypeError('Ambiguous native plugin cache: ' + id);
  const matches = scopes.filter(
    (entry) => object(entry) && entry.scope === target.scope,
  );
  if (!matches.length) return;
  const [record] = matches;
  if (
    matches.length !== 1 ||
    !object(record) ||
    typeof record.version !== 'string' ||
    !namePattern.test(record.version)
  )
    throw new TypeError('Invalid plugin version: ' + id);
  const relative =
    'plugins/cache/' + market + '/' + name + '/' + record.version;
  if (record.installPath !== resolve(target.home, relative))
    throw new TypeError('Untrusted plugin installation path: ' + id);
  return relative;
}
