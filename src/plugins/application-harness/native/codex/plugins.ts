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

import {
  checkPrivate,
  parseConfig,
  readData,
  checked,
  entries,
  type Location,
} from './config.js';
import {
  collectFiles,
  parseResourceServers,
  pluginId,
  serverSettings,
  type ResourceFile,
} from '../format.js';
import { canonical, object } from '../native-block.js';
import { permits, type DeliverySelection } from '../operations.js';
import type { Change } from '../transaction.js';

interface Field {
  id: string;
  field: string[];
  value: string;
}
type Values = Map<string, Field>;
export function pluginAlias(id: string) {
  return id.startsWith('plugins/') && id.includes('@')
    ? id.split('@')[0]
    : undefined;
}

export async function checkAlias(target: Location, id: string) {
  const name = id.split('@')[0]!.toLowerCase();
  const config = parseConfig((await readData(target, 'config.toml'))?.bytes);
  const states = config.plugins;
  if (
    object(states) &&
    Object.keys(states).some(
      (existing) =>
        existing !== id && existing.split('@')[0]!.toLowerCase() === name,
    )
  )
    throw new TypeError('Ambiguous installed Codex plugin: ' + id);
}

function localId(name: string) {
  return name + '@arsi-local';
}

// Unregistered additions use a dedicated local namespace. No remote
// marketplace is consulted and no user marketplace is updated.
export function pluginBindings(
  before: Values,
  after: Values,
  originals: Map<string, ResourceFile>,
  next: Map<string, ResourceFile>,
) {
  const plugins = new Map<string, string>();
  for (const { field } of [...before.values(), ...after.values()]) {
    if (field[0] !== 'plugins') continue;
    const name = field[1]!.split('@')[0]!;
    if (plugins.has(name) && plugins.get(name) !== field[1])
      throw new TypeError('Cannot change Codex plugin identity');
    plugins.set(name, field[1]!);
  }
  const files = (tree: Map<string, ResourceFile>) =>
    new Set(
      [...tree.keys()]
        .filter((path) => path.startsWith('plugins/'))
        .map((path) => path.split('/')[1]!),
    );
  const oldNames = files(originals);
  for (const name of files(next)) {
    if (oldNames.has(name) || plugins.has(name)) continue;
    const id = localId(name);
    plugins.set(name, id);
    const field = ['plugins', id, 'enabled'];
    after.set(JSON.stringify(field), {
      id: 'plugins/' + id,
      field,
      value: 'true',
    });
  }
  return plugins;
}

function group(table: Values, id: string) {
  const values: Record<string, unknown> = {};
  for (const [key, row] of table) {
    if (row.id !== id) continue;
    values[row.field[2]!] = JSON.parse(row.value);
    table.delete(key);
  }
  return canonical(values);
}

export function codexRegistrations(
  before: Values,
  after: Values,
  known: Set<string>,
  selected: (id: string) => boolean,
  input: DeliverySelection,
) {
  const changes: Change[] = [];
  for (const [key, { id, field }] of new Map([...before, ...after])) {
    if (!['plugins', 'mcp_servers'].includes(field[0]!)) continue;
    if (field[0] === 'mcp_servers' && field[2] !== 'url') continue;
    known.add(id);
    if (!selected(id) || before.has(key) === after.has(key)) continue;
    const deletion = before.has(key);
    if (!permits(input, id, deletion ? 'delete' : 'create', pluginAlias(id)))
      throw new TypeError(
        'Explicit authorization required for native registration: ' + id,
      );
    const value = group(deletion ? before : after, id);
    changes.push({
      id,
      field: field.slice(0, 2),
      path: 'config.toml',
      before: deletion ? value : null,
      after: deletion ? null : value,
    });
  }
  return changes;
}

export function validateRegistration(change: Change) {
  const [kind, name] = change.field as [string, string];
  if (
    change.path !== 'config.toml' ||
    (change.before === null) === (change.after === null)
  )
    throw new TypeError('Invalid native registration');
  const data = (change.after ?? change.before)!;
  checkPrivate(data);
  const entry: unknown = JSON.parse(data);
  if (!object(entry) || canonical(entry) !== data)
    throw new TypeError('Invalid native registration data');
  if (kind === 'plugins') {
    if (
      !pluginId.test(name) ||
      !name.endsWith('@arsi-local') ||
      change.id !== 'plugins/' + name ||
      typeof entry.enabled !== 'boolean' ||
      Object.keys(entry).length !== 1
    )
      throw new TypeError(
        'Only locally created plugins can be registered or removed',
      );
    return;
  }
  if (
    kind !== 'mcp_servers' ||
    change.id !== 'mcpServers/' + name ||
    !/^[a-zA-Z0-9][\w-]{0,63}$/u.test(name) ||
    typeof entry.url !== 'string'
  )
    throw new TypeError('Invalid MCP registration');
  parseResourceServers([{ name, url: entry.url, transport: 'http' }], 'codex');
  for (const [key, value] of Object.entries(entry)) {
    if (key === 'url') continue;
    if (
      !serverSettings.includes(key) ||
      (key === 'enabled'
        ? typeof value !== 'boolean'
        : !Array.isArray(value) ||
          value.some((v) => typeof v !== 'string' || !/^[-\w.]+$/u.test(v)))
    )
      throw new TypeError('Invalid MCP setting');
  }
}

export async function localCache(
  target: Location,
  plugin: string,
  files: Map<string, ResourceFile>,
) {
  if (
    target.scope !== 'user' ||
    !pluginId.test(plugin) ||
    !plugin.endsWith('@arsi-local')
  )
    throw new TypeError('Expected user-local Codex plugin');
  const name = plugin.split('@')[0]!;
  const manifest = files.get('plugins/' + name + '/.codex-plugin/plugin.json');
  const version =
    manifest &&
    JSON.parse(Buffer.from(manifest.data, 'base64').toString('utf8')).version;
  if (
    typeof version !== 'string' ||
    !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/u.test(version)
  )
    throw new TypeError(
      'Expected local Codex .codex-plugin/plugin.json with a version',
    );
  const parent = 'plugins/cache/arsi-local/' + name;
  return parent + '/' + version;
}

export async function checkLocalCache(
  target: Location,
  plugin: string,
  dir: string,
) {
  await checkAlias(target, plugin);
  const name = plugin.split('@')[0]!;
  for (const market of await entries(target, 'plugins/cache')) {
    if (!market.isDirectory()) continue;
    for (const entry of await entries(target, 'plugins/cache/' + market.name)) {
      if (entry.name.toLowerCase() !== name.toLowerCase()) continue;
      const parent = 'plugins/cache/' + market.name + '/' + entry.name;
      if (!entry.isDirectory() || !dir.startsWith(parent + '/'))
        throw new TypeError('Ambiguous local Codex plugin cache');
      for (const item of await entries(target, parent)) {
        const path = parent + '/' + item.name;
        if (!item.isDirectory() || path !== dir)
          throw new TypeError('Unexpected Codex cache version');
      }
    }
  }
}

export async function installedFiles(
  target: Location,
  dir: string,
): Promise<ResourceFile[]> {
  const root = await checked(target, dir);
  return collectFiles(root, undefined, true).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' && error.path === root) return [];
      throw error;
    },
  );
}
