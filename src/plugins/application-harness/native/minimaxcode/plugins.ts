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

import type { DirectoryHome } from '../inventory.js';
export function parseListing(
  _target: DirectoryHome,
  text: string,
  valid: (name: string) => boolean,
  add: (name: string, enabled: boolean) => void,
) {
  const data = JSON.parse(text);
  if (!Array.isArray(data?.installed))
    throw new TypeError('Unsupported MiniMax plugin listing');
  for (const row of data.installed) {
    if (row?.marketplaceName !== 'local' || row.installed !== true) continue;
    if (
      typeof row.name !== 'string' ||
      !valid(row.name) ||
      row.pluginId !== row.name + '@local' ||
      typeof row.enabled !== 'boolean'
    )
      throw new TypeError('Ambiguous MiniMax plugin');
    add(row.name, row.enabled);
  }
}
