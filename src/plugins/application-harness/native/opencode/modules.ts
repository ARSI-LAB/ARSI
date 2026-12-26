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
import { fileURLToPath } from 'node:url';
import { readData } from '../files.js';
import type { DirectoryHome } from '../inventory.js';
import { json, decoder } from '../registry-data.js';
import type { Installation } from '../adapter.js';

export async function checkModuleRemoval(target: DirectoryHome, file: string) {
  for (const path of ['opencode.json', 'opencode.jsonc']) {
    const config = await readData(target, path);
    if (!config) continue;
    const { plugin } = json(decoder.decode(config.bytes)).data;
    if (plugin === undefined) continue;
    if (!Array.isArray(plugin))
      throw new TypeError('Expected OpenCode plugin list');
    for (const record of plugin) {
      const specifier = Array.isArray(record) ? record[0] : record;
      if (typeof specifier !== 'string')
        throw new TypeError('Expected an OpenCode plugin specifier');
      const location = specifier.startsWith('file:')
        ? fileURLToPath(specifier)
        : specifier;
      const resolved = resolve(target.home, location);
      if (resolved === resolve(target.home, file))
        throw new TypeError(
          'Cannot remove an explicitly imported OpenCode module',
        );
    }
  }
}

export const modules: Installation['module'] = {
  snapshot(name) {
    const file = /^[a-zA-Z0-9][\w.-]{0,92}\.([jt]s)$/u.exec(name);
    return file ? 'index.' + file[1] : undefined;
  },
  async validate(target, item, file) {
    if (item.switch && !file)
      throw new TypeError(
        'Only auto-discovered OpenCode .js or .ts modules can be switched',
      );
    if (file && item.after === null) await checkModuleRemoval(target, file);
  },
};
