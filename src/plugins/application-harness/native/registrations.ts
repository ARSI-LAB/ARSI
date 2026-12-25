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

import { decoder, namePattern, group, json } from './registry-data.js';
import type { Registration, RegistrationFormat } from './adapter.js';
import { installation } from './registry.js';
import { isDeepStrictEqual } from 'node:util';
import { parse as parseToml } from 'smol-toml';
import { isMap, isScalar } from 'yaml';
import { object } from './native-block.js';
import { checked, maybeStat, readData } from './files.js';
import type { DirectoryHome } from './inventory.js';
import type { Change } from './transaction.js';

type Table = Record<string, unknown>;
const implicit = 'implicit-enabled';

function parse(path: string, text: string): Table {
  return path.endsWith('.toml') ? parseToml(text) : json(text).data;
}
// Addresses in receipts use the registered name, never a mutable array index.
function records(path: string, data: Table, format: RegistrationFormat) {
  const out = new Map<string, Registration>();
  function add(id: string, field: string[], value: unknown) {
    if (out.has(id))
      throw new TypeError('Ambiguous native registration: ' + id);
    if (typeof value !== 'boolean')
      throw new TypeError('Invalid native switch: ' + id);
    out.set(id, { id, path, field, value });
  }
  if (format.plugins === 'index') {
    if (data.version !== 1 || !Array.isArray(data.plugins))
      throw new TypeError('Unsupported plugin index');
    for (const item of data.plugins) {
      if (
        !object(item) ||
        typeof item.id !== 'string' ||
        !namePattern.test(item.id)
      )
        continue;
      if (typeof item.enabled === 'boolean')
        add(
          'plugins/' + item.id,
          ['plugins', item.id, 'enabled'],
          item.enabled,
        );
    }
    return out;
  }
  if (format.plugins) {
    const nested = format.plugins === 'nestedFlags';
    const table = format.plugins === 'table' ? 'plugins' : 'enabledPlugins';
    const plugins = group(nested ? group(data, 'plugins') : data, table);
    for (const [key, entry] of Object.entries(plugins)) {
      const [name, market, ...rest] = key.split('@');
      if (
        !namePattern.test(name) ||
        rest.length ||
        (market !== undefined && !namePattern.test(market))
      )
        continue;
      if (table === 'enabledPlugins')
        add(
          'plugins/' + name,
          nested ? ['plugins', table, key] : [table, key],
          entry,
        );
      else if (object(entry) && Object.hasOwn(entry, 'enabled'))
        add('plugins/' + name, [table, key, 'enabled'], entry.enabled);
    }
  }
  const table = format.servers;
  if (table)
    for (const [name, entry] of Object.entries(group(data, table))) {
      if (!namePattern.test(name) || !object(entry)) continue;
      // Do not synthesize a server for a nonexistent or partial registration.
      if (
        !Object.hasOwn(entry, 'enabled') &&
        !Object.hasOwn(entry, 'url') &&
        !Object.hasOwn(entry, 'command')
      )
        continue;
      add(
        'mcpServers/' + name,
        [table, name, 'enabled'],
        Object.hasOwn(entry, 'enabled') ? entry.enabled : true,
      );
    }
  return out;
}

export async function registry(target: DirectoryHome) {
  const result = new Map<string, Registration>();
  for (const [path, format] of Object.entries(
    installation(target.solver).profile?.registries ?? {},
  )) {
    const file = await readData(target, path);
    if (!file) continue;
    const data = parse(path, decoder.decode(file.bytes));
    const rows = format.list
      ? await format.list(target, data)
      : records(path, data, format);
    for (const [id, row] of rows) result.set(id, row);
  }
  return result;
}

// Resolve only the active version, never the newest directory in a cache.
export async function registryDirectory(
  target: DirectoryHome,
  id: string,
): Promise<string | undefined> {
  if (!id.startsWith('plugins/')) return;
  const name = id.slice('plugins/'.length);
  if (!namePattern.test(name))
    throw new TypeError('Invalid registered plugin name');
  const cache = installation(target.solver).profile?.cache;
  if (!cache) return;
  const relative = await cache(
    target,
    name,
    (await registry(target)).get(id)?.field[1],
  );
  if (!relative) return;
  if (!(await maybeStat(await checked(target, relative)))?.isDirectory())
    throw new TypeError('Missing registered plugin cache: ' + id);
  return relative;
}

function address(
  row: Registration,
  data: Table,
  format: RegistrationFormat,
): (string | number)[] {
  if (format.address) return format.address(row, data);
  if (format.plugins !== 'index') return row.field;
  const plugins = data.plugins;
  if (!Array.isArray(plugins)) throw new TypeError('Invalid plugin index');
  const index = plugins.findIndex((v) => object(v) && v.id === row.field[1]);
  if (index < 0) throw new TypeError('Plugin no longer installed');
  return ['plugins', index, 'enabled'];
}

function editJson(text: string, keys: (string | number)[], change: Change) {
  const { doc } = json(text);
  const node = doc.getIn(keys, true);
  const token = ',"enabled":false';
  if (change.restore === implicit) {
    if (
      !isScalar(node) ||
      !node.range ||
      !text.slice(0, node.range[1]).endsWith(token)
    )
      throw new TypeError('Implicit registration changed');
    return (
      text.slice(0, node.range[1] - token.length) + text.slice(node.range[1])
    );
  }
  if (!node) {
    const parent = doc.getIn(keys.slice(0, -1), true);
    if (
      !isMap(parent) ||
      !parent.range ||
      !parent.items.length ||
      change.after !== 'false'
    )
      throw new TypeError('Missing native switch');
    const offset = parent.range[1] - 1;
    change.restore = implicit;
    return text.slice(0, offset) + token + text.slice(offset);
  }
  if (!isScalar(node) || !node.range || typeof node.value !== 'boolean')
    throw new TypeError('Expected native boolean');
  return (
    text.slice(0, node.range[0]) + change.after + text.slice(node.range[1])
  );
}

function editToml(text: string, change: Change) {
  const [table, key] = change.field!;
  const lines = text.match(/[^\n]*(?:\n|$)/gu) ?? [];
  const header = lines.findIndex((line) => {
    if (!/^\s*\[/u.test(line)) return false;
    try {
      const parent = parseToml(line)[table];
      return object(parent) && Object.hasOwn(parent, key);
    } catch {
      return false;
    }
  });
  if (header < 0)
    throw new TypeError('Expected a standalone TOML registration');
  const eol = lines[header].endsWith('\r\n') ? '\r\n' : '\n';
  const token = 'enabled = false' + eol;
  if (change.restore === implicit) {
    if (lines[header + 1] !== token)
      throw new TypeError('Implicit registration changed');
    lines.splice(header + 1, 1);
    return lines.join('');
  }
  for (let i = header + 1; i < lines.length && !/^\s*\[/u.test(lines[i]); i++) {
    const match =
      /^(\s*enabled\s*=\s*)(true|false)([ \t]*(?:#[^\r\n]*)?\r?\n?)$/u.exec(
        lines[i],
      );
    if (!match) continue;
    lines[i] = match[1] + change.after + match[3];
    return lines.join('');
  }
  if (change.after !== 'false' || !lines[header].endsWith('\n'))
    throw new TypeError('Missing native switch');
  change.restore = implicit;
  lines.splice(header + 1, 0, token);
  return lines.join('');
}

export async function registryEditor(target: DirectoryHome, changes: Change[]) {
  const installed = await registry(target);
  const format = (row: Registration) =>
    installation(target.solver).profile!.registries![row.path];

  const allowed = new Map<string, Registration>();
  for (const change of changes) {
    const row = installed.get(change.id);
    const identity = JSON.stringify(change.field);
    if (
      !row ||
      row.path !== change.path ||
      !isDeepStrictEqual(change.field, row.field) ||
      allowed.has(identity) ||
      !['true', 'false'].includes(change.before ?? '') ||
      !['true', 'false'].includes(change.after ?? '') ||
      change.before === change.after ||
      (change.switch !== undefined &&
        change.switch !== (change.after === 'true' ? 'enable' : 'disable')) ||
      (change.restore !== undefined &&
        !format(row).update &&
        (change.restore !== implicit ||
          change.after !== 'true' ||
          !row.id.startsWith('mcpServers/'))) ||
      change.splice !== undefined ||
      change.newDocument !== undefined ||
      change.archive !== undefined
    )
      throw new TypeError('Invalid native registry change: ' + change.id);
    allowed.set(identity, row);
  }
  function entry(field: string[]) {
    const row = allowed.get(JSON.stringify(field));
    if (!row) throw new TypeError('Unknown native registry field');
    return row;
  }
  function read(bytes: Buffer, field: string[]) {
    const row = entry(field);
    const data = parse(row.path, decoder.decode(bytes));
    const handler = format(row);
    if (handler.read) return handler.read(row, data);
    const current = records(row.path, data, handler).get(row.id);
    if (!current || !isDeepStrictEqual(current.field, row.field)) return null;
    return String(current.value);
  }
  return {
    read,
    conflict(bytes: Buffer, field: string[]) {
      return read(bytes, field) === null;
    },
    update(bytes: Buffer, change: Change) {
      const row = entry(change.field!);
      if (read(bytes, row.field) !== change.before)
        throw new TypeError('Native registration changed');
      const text = decoder.decode(bytes);
      const expected = parse(row.path, text);
      const handler = format(row);
      if (handler.update) {
        const result = handler.update(text, expected, change);
        if (!isDeepStrictEqual(expected, parse(row.path, result)))
          throw new TypeError('Protected registry setting changed');
        return Buffer.from(result);
      }
      const keys = address(row, expected, handler);
      const parent = keys
        .slice(0, -1)
        .reduce<unknown>(
          (v, k) =>
            Array.isArray(v) ? v[Number(k)] : object(v) ? v[k] : undefined,
          expected,
        );
      if (!object(parent)) throw new TypeError('Missing native registration');
      const leaf = keys.at(-1)!;
      const restore = change.restore === implicit;
      const wasImplicit = !Object.hasOwn(parent, leaf);
      if (restore) delete parent[leaf];
      else parent[leaf] = change.after === 'true';
      const result = row.path.endsWith('.toml')
        ? editToml(text, change)
        : editJson(text, keys, change);
      if (!isDeepStrictEqual(expected, parse(row.path, result)))
        throw new TypeError('Protected registry setting changed');
      if (restore) delete change.restore;
      else if (wasImplicit !== (change.restore === implicit))
        throw new TypeError('Unsafe native registration syntax');
      return Buffer.from(result);
    },
  };
}
