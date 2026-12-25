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

import { isDeepStrictEqual } from 'node:util';
import { parse as toml } from 'smol-toml';
import { parseDocument } from 'yaml';
import { parseResourceServers } from './format.js';
import { installation } from './registry.js';
import { checkPrivate, readData, type NativeLocation } from './files.js';
import type { Change } from './transaction.js';
import type { ResourceFile } from './format.js';
import { canonical, readBlock, updateBlock } from './native-block.js';
import { permits, type DeliverySelection } from './operations.js';

interface Field {
  id: string;
  path: string;
  field: string[];
  value: unknown;
}
type Home = NativeLocation & { solver: string };
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
type Doc = Record<string, unknown>;
function obj(value: unknown): value is Doc {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function json(text: string) {
  const doc = parseDocument(text, {
    schema: 'json',
    uniqueKeys: true,
    logLevel: 'silent',
  });
  if (
    doc.errors.length ||
    doc.warnings.length ||
    !isDeepStrictEqual(doc.toJS({ maxAliasCount: 0 }), JSON.parse(text))
  )
    throw new TypeError('Ambiguous native JSON');
  return doc;
}

function settingsValue(solver: string, key: string, value: unknown) {
  if (!installation(solver).homeFiles.settings?.keys.includes(key))
    return false;
  if (
    [
      'alwaysThinkingEnabled',
      'spinnerTipsEnabled',
      'includeCoAuthoredBy',
      'quietStartup',
      'hideThinkingBlock',
    ].includes(key)
  )
    return typeof value === 'boolean';
  if (key === 'maxTurns')
    return Number.isSafeInteger(value) && Number(value) > 0;
  if (key === 'defaultThinkingLevel')
    return (
      ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'].includes(
        String(value),
      ) && typeof value === 'string'
    );
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 256 &&
    !/[\x00-\x1f]/u.test(value)
  );
}

// Only literal remote endpoints. A new destination may never inherit private headers or auth.
function remote(solver: string, name: string, value: unknown) {
  const profile = installation(solver).homeFiles.servers;
  if (!profile || !obj(value)) return;
  const adapter = installation(solver).profile;
  const endpoint = adapter?.endpoint ?? 'url';
  if (
    !Object.hasOwn(value, endpoint) ||
    Object.keys(value).some(
      (k) =>
        ![endpoint, 'type', 'enabled', 'transport'].includes(k) &&
        !adapter?.extra?.(k, value[k]),
    ) ||
    ('enabled' in value &&
      value.enabled !== true &&
      !(value.enabled === false && adapter?.disabledServer)) ||
    ('type' in value && value.type !== (profile.type ?? 'http')) ||
    ('transport' in value &&
      !['http', 'streamable-http'].includes(String(value.transport)))
  )
    return;
  const server = { name, transport: 'http', url: value[endpoint] };
  try {
    parseResourceServers([server], solver);
    checkPrivate(JSON.stringify(server));
    return server;
  } catch {
    return;
  }
}

function fields(solver: string, path: string, text: string): Field[] {
  const config = installation(solver).profile?.config;
  if (config) return config.fields(text).map((item) => ({ ...item, path }));
  const { settings, servers } = installation(solver).homeFiles;
  const data = path.endsWith('.toml')
    ? toml(text)
    : json(text).toJS({ maxAliasCount: 0 });
  if (!obj(data)) throw new TypeError('Expected native settings object');
  const result: Field[] = [];
  if (settings?.path === path)
    for (const key of settings.keys) {
      if (Object.hasOwn(data, key) && settingsValue(solver, key, data[key])) {
        try {
          checkPrivate(JSON.stringify(data[key]));
        } catch {
          continue;
        }
        result.push({
          id: 'settings/' + key,
          path,
          field: [key],
          value: data[key],
        });
      }
    }
  if (servers?.path === path) {
    const all = data[servers.table];
    if (obj(all))
      for (const [name, value] of Object.entries(all)) {
        const server = remote(solver, name, value);
        if (server)
          result.push({
            id: 'mcpServers/' + name,
            path,
            field: [
              servers.table,
              name,
              installation(solver).profile?.endpoint ?? 'url',
            ],
            value: server.url,
          });
      }
  }
  return result;
}

export async function installedFields(target: Home) {
  const { settings, servers } = installation(target.solver).homeFiles;
  const out = new Map<string, Field>();
  for (const path of new Set([
    settings?.path,
    servers?.path,
    installation(target.solver).profile?.config?.path,
  ])) {
    if (!path) continue;
    const file = await readData(target, path);
    if (!file) continue;
    const text = decoder.decode(file.bytes);
    for (const item of fields(target.solver, path, text)) {
      if (out.has(item.id))
        throw new TypeError('Ambiguous native ID ' + item.id);
      out.set(item.id, item);
    }
  }
  return out;
}

export async function captureFields(
  target: Home,
  ids: string[],
): Promise<ResourceFile[]> {
  const selected = await installedFields(target);
  const files: ResourceFile[] = [];
  const settings: Doc = {};
  function add(path: string, text: string) {
    files.push({
      path,
      data: Buffer.from(text).toString('base64'),
      executable: false,
    });
  }
  const config = installation(target.solver).profile?.config;
  if (config) {
    const keys = ids.filter((id) => selected.has(id));
    if (keys.length)
      add(
        config.path,
        config.snapshot(
          decoder.decode((await readData(target, config.path))!.bytes),
          keys,
        ),
      );
    return files;
  }
  for (const id of ids) {
    if (!/^(?:mcpServers|settings)\//u.test(id)) continue;
    const item = selected.get(id);
    if (!item) throw new TypeError('Native field unavailable ' + id);
    const name = id.split('/')[1]!;
    if (id.startsWith('mcpServers/'))
      add(
        'mcp/' + name + '.json',
        JSON.stringify({ name, transport: 'http', url: item.value }, null, 2) +
          '\n',
      );
    else settings[name] = item.value;
  }
  if (Object.keys(settings).length)
    add(
      installation(target.solver).nativeConfig!,
      JSON.stringify(settings, null, 2) + '\n',
    );
  return files;
}

function projected(solver: string, files: Map<string, ResourceFile>) {
  const caps = installation(solver);
  const out = new Map<string, string>();
  for (const [path, file] of files) {
    if (
      path === caps.nativeConfig &&
      (caps.homeFiles.settings || caps.profile?.config)
    ) {
      const text = decoder.decode(Buffer.from(file.data, 'base64'));
      checkPrivate(text);
      if (caps.profile?.config) {
        const items = caps.profile.config.fields(text);
        for (const item of items) {
          if (out.has(item.id)) throw new TypeError('Duplicate native field');
          out.set(item.id, JSON.stringify(item.value));
        }
      } else {
        const data = json(text).toJS({ maxAliasCount: 0 });
        if (!obj(data)) throw new TypeError('Expected captured settings');
        for (const [key, value] of Object.entries(data)) {
          if (!settingsValue(solver, key, value))
            throw new TypeError('Unsupported native setting ' + key);
          out.set('settings/' + key, JSON.stringify(value));
        }
      }
    } else if (path.startsWith('mcp/') && caps.homeFiles.servers) {
      const data = json(decoder.decode(Buffer.from(file.data, 'base64'))).toJS({
        maxAliasCount: 0,
      });
      if (
        !obj(data) ||
        typeof data.name !== 'string' ||
        path !== 'mcp/' + data.name + '.json' ||
        data.transport !== 'http' ||
        Object.keys(data).length !== 3 ||
        !remote(solver, data.name, {
          [installation(solver).profile?.endpoint ?? 'url']: data.url,
        })
      )
        throw new TypeError('Expected public HTTP MCP resource');
      out.set('mcpServers/' + data.name, JSON.stringify(data.url));
    }
  }
  return out;
}

// New entries never set trust flags or inherit a remote's credentials.
function registration(solver: string, url: string) {
  const make = installation(solver).profile?.register;
  if (!make) throw new TypeError('Unsupported native MCP registration');
  return make(url);
}

export async function fieldChanges(
  target: Home,
  before: Map<string, ResourceFile>,
  after: Map<string, ResourceFile>,
  known: Set<string>,
  input: DeliverySelection,
  directions = new Map<string, 'enable' | 'disable'>(),
) {
  const prior = projected(target.solver, before);
  const next = projected(target.solver, after);
  const changes: Change[] = [];
  if (!prior.size && !next.size) return changes;
  const current = await installedFields(target);
  for (const id of new Set([...prior.keys(), ...next.keys()])) {
    known.add(id);
    if (input.only && !input.only.includes(id)) continue;
    if (prior.get(id) === next.get(id)) continue;
    const field = current.get(id);
    const servers = installation(target.solver).homeFiles.servers;
    if (
      servers &&
      id.startsWith('mcpServers/') &&
      prior.has(id) !== next.has(id)
    ) {
      const deletion = prior.has(id);
      const direction = directions.get(id);
      if (!permits(input, id, direction ?? (deletion ? 'delete' : 'create')))
        throw new TypeError(
          'Explicit authorization required for native registration: ' + id,
        );
      const value = canonical(
        registration(
          target.solver,
          JSON.parse((prior.get(id) ?? next.get(id))!),
        ),
      );
      changes.push({
        id,
        ...(direction ? { switch: direction } : {}),
        path: servers.path,
        field: [servers.table, id.split('/')[1]!],
        before: deletion ? value : null,
        after: deletion ? null : value,
      });
      continue;
    }
    if (!prior.has(id) || !next.has(id) || !field)
      throw new TypeError('Only existing safe fields can be updated: ' + id);
    changes.push({
      id,
      path: field.path,
      field: field.field,
      before: prior.get(id)!,
      after: next.get(id)!,
    });
  }
  return changes;
}

export async function nativeFields(target: Home, changes: Change[]) {
  const installed = await installedFields(target);
  const paths = new Map<string, Field>();
  const servers = installation(target.solver).homeFiles.servers;
  const block = (field: string[]) =>
    servers && field.length === 2 && field[0] === servers.table;
  const parseBlock = (text: string): Doc => {
    const data = servers!.path.endsWith('.toml')
      ? toml(text)
      : json(text).toJS({ maxAliasCount: 0 });
    if (!obj(data)) throw new TypeError('Expected native settings object');
    return data;
  };
  const seen = new Set<string>();
  for (const change of changes) {
    if (!change.field) continue;
    const identity = JSON.stringify(change.field);
    if (seen.has(identity)) throw new TypeError('Repeated native field');
    seen.add(identity);
    if (servers && block(change.field)) {
      const name = change.field[1]!;
      const data = change.before ?? change.after;
      if (
        change.path !== servers.path ||
        change.id !== 'mcpServers/' + name ||
        !data ||
        (change.before === null) === (change.after === null)
      )
        throw new TypeError('Invalid native registration');
      const valid = remote(target.solver, name, JSON.parse(data));
      if (
        !valid ||
        typeof valid.url !== 'string' ||
        canonical(registration(target.solver, valid.url)) !== data
      )
        throw new TypeError('Invalid or private MCP registration');
      continue;
    }
    const entry = installed.get(change.id);
    if (
      !entry ||
      entry.path !== change.path ||
      !isDeepStrictEqual(entry.field, change.field) ||
      change.before === null ||
      change.after === null
    )
      throw new TypeError('Invalid or private native field ' + change.id);
    const key = JSON.stringify(entry.field);
    paths.set(key, entry);
    checkPrivate(change.before);
    checkPrivate(change.after);
    if (change.restore !== undefined) {
      if (typeof change.restore !== 'string' || /[\r\n]/u.test(change.restore))
        throw new TypeError('Invalid native restore literal');
      checkPrivate(change.restore);
    }
  }
  function find(text: string, field: string[]) {
    const entry = paths.get(JSON.stringify(field))!;
    return fields(target.solver, entry.path, text).find(
      (x) => x.id === entry.id && isDeepStrictEqual(x.field, entry.field),
    );
  }
  return {
    read(bytes: Buffer, field: string[]) {
      if (block(field))
        return readBlock(parseBlock(decoder.decode(bytes)), field);
      const item = find(decoder.decode(bytes), field);
      return item ? JSON.stringify(item.value) : null;
    },
    conflict(bytes: Buffer, field: string[]) {
      if (block(field)) return false;
      const check = installation(target.solver).profile?.checkServer;
      if (check && field.length === 3) {
        const group = parseBlock(decoder.decode(bytes))[field[0]!];
        const server = obj(group) && group[field[1]!];
        if (obj(server)) check(server);
      }
      return !find(decoder.decode(bytes), field);
    },
    update(bytes: Buffer, change: Change) {
      const text = decoder.decode(bytes);
      const field = change.field!;
      if (block(field))
        return updateBlock(text, parseBlock(text), change, parseBlock);
      let updated: string;
      const config = installation(target.solver).profile?.config;
      if (config) updated = config.update(text, change);
      else {
        const tomlFile = change.path.endsWith('.toml');
        const doc = tomlFile ? undefined : json(text);
        const expected: Doc = tomlFile
          ? toml(text)
          : doc!.toJS({ maxAliasCount: 0 });
        let parent = expected;
        for (const part of field.slice(0, -1)) parent = parent[part] as Doc;
        parent[field.at(-1)!] = JSON.parse(change.after!);
        const literal = change.restore ?? change.after!;
        if (tomlFile) {
          const lines = text.split('\n');
          const line = lines.findIndex((value, i) => {
            const match =
              /^(\s*url\s*=\s*)("(?:\\.|[^"\\])*"|'[^']*')(\s*(?:#.*)?\r?)$/u.exec(
                value,
              );
            if (!match) return false;
            try {
              if (
                !isDeepStrictEqual(
                  toml(
                    lines
                      .map((line, j) =>
                        j === i ? match[1] + literal + match[3] : line,
                      )
                      .join('\n'),
                  ),
                  expected,
                )
              )
                return false;
              change.restore = match[2]!;
              lines[i] = match[1] + literal + match[3];
              return true;
            } catch {
              return false;
            }
          });
          if (line < 0)
            throw new TypeError('Expected a single-line native MCP URL');
          updated = lines.join('\n');
        } else {
          const node = doc!.getIn(field, true) as { range?: number[] };
          if (!node?.range) throw new TypeError('Missing native field');
          const [start, end] = node.range;
          change.restore = text.slice(start, end);
          updated = text.slice(0, start) + literal + text.slice(end);
          if (
            !isDeepStrictEqual(
              json(updated).toJS({ maxAliasCount: 0 }),
              expected,
            )
          )
            throw new TypeError('Protected setting changed');
        }
      }
      if (JSON.stringify(find(updated, field)?.value) !== change.after)
        throw new TypeError('Invalid native field value');
      return Buffer.from(updated);
    },
  };
}
