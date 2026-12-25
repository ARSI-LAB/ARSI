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

import { object } from '../native-block.js';
import { checked, maybeStat, readData } from '../files.js';
import type { DirectoryHome } from '../inventory.js';
import type { RegistrationFormat } from '../adapter.js';

export const catalog = 'agent/workspace/plugins/plugin_packages';
export const jiuwenMarketplace = catalog + '/marketplace.json';

type Table = Record<string, unknown>;

// The native equipment gate reads installed. The separate skills_state.json
// and the legacy enabled field do not control plugin package loading.
function index(data: Table) {
  const items = new Map<string, { position: number; installed: boolean }>();
  if (!Array.isArray(data.plugins))
    throw new TypeError('Expected JiuwenSwarm marketplace plugins');
  const seen = new Set<string>();
  for (const [position, entry] of data.plugins.entries()) {
    if (!object(entry) || typeof entry.id !== 'string') continue;
    const name = entry.id.toLowerCase();
    if (seen.has(name)) throw new TypeError('Ambiguous JiuwenSwarm package');
    seen.add(name);
    if (
      entry.source === 'builtin' &&
      /^[a-z0-9][a-z0-9_-]*$/u.test(entry.id) &&
      typeof entry.installed === 'boolean'
    )
      items.set(name, { position, installed: entry.installed });
  }
  return items;
}

export async function jiuwenRegistrations(target: DirectoryHome, data: Table) {
  const result = new Map<
    string,
    { id: string; path: string; field: string[]; value: boolean }
  >();
  if (target.solver !== 'jiuwenswarm' || target.scope !== 'user') return result;
  for (const [name, { installed }] of index(data)) {
    const file = await readData(
      target,
      catalog + '/built_in/' + name + '/manifest.json',
    );
    if (!file) continue;
    if (await maybeStat(await checked(target, catalog + '/local/' + name)))
      throw new TypeError(
        'Conflicting JiuwenSwarm local and built-in packages',
      );
    const manifest: unknown = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(file.bytes),
    );
    if (
      !object(manifest) ||
      manifest.package_type !== 'plugin' ||
      manifest.id !== name
    )
      throw new TypeError('JiuwenSwarm package identity mismatch');
    const id = 'packages/' + name;
    result.set(id, {
      id,
      path: jiuwenMarketplace,
      field: ['plugins', name, 'installed'],
      value: installed,
    });
  }
  return result;
}

// Resolve by stable ID on every read so that list reordering is harmless.
export function jiuwenAddress(
  row: { id: string; field: string[] },
  data: Table,
): (string | number)[] {
  const [group, name, flag] = row.field;
  const item = index(data).get(name);
  if (
    !item ||
    row.field.length !== 3 ||
    group !== 'plugins' ||
    flag !== 'installed' ||
    row.id !== 'packages/' + name
  )
    throw new TypeError('JiuwenSwarm package registration changed');
  return [group, item.position, flag];
}

export const packages: RegistrationFormat = {
  list: jiuwenRegistrations,
  address: jiuwenAddress,
  read(row, data) {
    const [, index] = jiuwenAddress(row, data);
    const item = Array.isArray(data.plugins) && data.plugins[Number(index)];
    return object(item) ? String(item.installed) : null;
  },
};
