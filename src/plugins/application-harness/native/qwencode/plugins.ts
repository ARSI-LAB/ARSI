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

import { basename, join } from 'node:path';
import type { DirectoryHome } from '../inventory.js';
export function parseListing(
  target: DirectoryHome,
  text: string,
  valid: (name: string) => boolean,
  add: (name: string, enabled: boolean) => void,
) {
  let current: string | undefined;
  for (const row of text.split(/\r?\n/u)) {
    const location = /^\s*Path: (.+)$/u.exec(row);
    if (location) {
      const name = basename(location[1]!);
      current =
        valid(name) && location[1] === join(target.home, 'extensions', name)
          ? name
          : undefined;
    }
    const match = /^\s*Enabled \(User\): (true|false)\s*$/u.exec(row);
    if (match && current) {
      add(current, match[1] === 'true');
      current = undefined;
    }
  }
}
