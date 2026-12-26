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
import { isMap, parseDocument } from 'yaml';
import type { Change } from './transaction.js';

type Table = Record<string, unknown>;
const tomlTable = (value: Table): Table =>
  Object.assign(Object.create(null), value);

export function object(value: unknown): value is Table {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
export function canonical(value: unknown) {
  if (!object(value)) throw new TypeError('Expected native table');
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(value).sort(([a], [b]) => (a === b ? 0 : a < b ? -1 : 1)),
    ),
  );
}

export function readBlock(config: Table, field: string[]) {
  const [group, name] = field as [string, string];
  if (!Object.hasOwn(config, group)) return null;
  const parent = config[group];
  if (!object(parent)) throw new TypeError('Expected a native table');
  if (!Object.hasOwn(parent, name)) return null;
  return canonical(parent[name]);
}

// Locate standalone tables only. Refuse to store comments, unselected keys
// or portions of a multiline TOML string in the recovery receipt.
function tableRange(text: string, group: string, name: string, entry: Table) {
  const lines = text.match(/[^\n]*(?:\n|$)/gu) ?? [];
  let offset = 0;
  for (const [index, line] of lines.entries()) {
    const start = offset;
    offset += line.length;
    if (!/^\s*\[[^#]+\]\s*$/u.test(line)) continue;
    const assignments = lines.slice(
      index + 1,
      index + 1 + Object.keys(entry).length,
    );
    if (!assignments.every((value) => /^\s*\w+\s*=[^#\r\n]+\s*$/u.test(value)))
      continue;
    const remove = line + assignments.join('');
    try {
      if (
        isDeepStrictEqual(
          toml(remove),
          tomlTable({ [group]: tomlTable({ [name]: tomlTable(entry) }) }),
        )
      )
        return { offset: start, remove, insert: '' };
    } catch {
      // Another section or an unsupported TOML spelling.
    }
  }
  throw new TypeError(
    'Expected an isolated native table with simple assignments',
  );
}

function jsonRange(
  text: string,
  group: string,
  name: string,
  entry: Table,
  create: boolean,
  missing: boolean,
) {
  const doc = parseDocument(text, {
    schema: 'json',
    uniqueKeys: true,
    logLevel: 'silent',
  });
  if (doc.errors.length || doc.warnings.length)
    throw new TypeError('Ambiguous native JSON');
  const parent = missing ? doc.contents : doc.get(group, true);
  if (!isMap(parent) || !parent.range)
    throw new TypeError('Expected native JSON table');
  const key = missing ? group : name;
  if (create) {
    const insert =
      (parent.items.length ? ',' : '') +
      JSON.stringify(key) +
      ':' +
      JSON.stringify(missing ? { [name]: entry } : entry);
    return { offset: parent.range[1] - 1, insert, remove: '' };
  }
  const ranges = parent.items.map((pair) => {
    const k = pair.key as { value?: string; range?: number[] };
    const v = pair.value as { range?: number[] };
    if (!k?.range || !v?.range) throw new TypeError('Expected JSON property');
    return { key: k.value, start: k.range[0]!, end: v.range[1]! };
  });
  const index = ranges.findIndex((item) => item.key === key);
  const pair = ranges[index];
  if (!pair) throw new TypeError('Missing JSON property');
  const offset = ranges[index - 1]?.end ?? pair.start;
  const end = index === 0 ? (ranges[1]?.start ?? pair.end) : pair.end;
  return { offset, remove: text.slice(offset, end), insert: '' };
}

export function updateBlock(
  text: string,
  config: Table,
  change: Change,
  parse: (text: string) => Table,
) {
  const [group, name] = change.field as [string, string];
  const isJson = change.path.endsWith('.json');
  const create = change.before === null;
  const entry = JSON.parse((change.after ?? change.before)!);
  if (!object(entry) || (change.after === null) === create)
    throw new TypeError('Invalid table action');
  const parent = Object.hasOwn(config, group) ? config[group] : undefined;
  if (parent !== undefined && !object(parent))
    throw new TypeError('Expected native parent table');
  // Claude Code accepts an empty server map, but rejects a standalone
  // .mcp.json without that key. An undo still replays the original shape.
  const required = change.path === '.mcp.json' && group === 'mcpServers';
  const missing =
    change.splice?.parentAbsent ??
    (create
      ? parent === undefined
      : !required && Object.keys(parent ?? {}).length === 1);
  const table: Table = isJson ? { ...parent } : tomlTable({ ...parent });
  if (create) table[name] = isJson ? entry : tomlTable(entry);
  else delete table[name];
  if (Object.keys(table).length || !missing) config[group] = table;
  else delete config[group];
  let edit = change.splice;
  if (!edit) {
    if (isJson)
      edit = {
        ...jsonRange(text, group, name, entry, create, missing),
        parentAbsent: missing,
      };
    else if (create) {
      const eol = text.includes('\r\n') ? '\r\n' : '\n';
      const lines = [
        '[' + group + '.' + JSON.stringify(name) + ']',
        ...Object.entries(entry).map(
          ([key, v]) => key + ' = ' + JSON.stringify(v),
        ),
        '',
      ];
      const insert =
        (text && !text.endsWith('\n') ? eol : '') + lines.join(eol);
      edit = { offset: text.length, remove: '', insert, parentAbsent: missing };
    } else
      edit = { ...tableRange(text, group, name, entry), parentAbsent: missing };
  }
  let { offset } = edit;
  const { remove, insert } = edit;
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    typeof remove !== 'string' ||
    typeof insert !== 'string' ||
    (create ? !!remove || !insert : !!insert || !remove) ||
    (!isJson && /[#]/u.test(remove + insert))
  )
    throw new TypeError('Invalid native recovery record');
  if (remove && !text.startsWith(remove, offset)) {
    offset = text.indexOf(remove);
    if (offset < 0 || offset !== text.lastIndexOf(remove))
      throw new TypeError('Native block changed during recovery');
  }
  const next =
    text.slice(0, offset) + insert + text.slice(offset + remove.length);
  if (!isDeepStrictEqual(parse(next), config))
    throw new TypeError('Protected native setting changed');
  change.splice = {
    offset,
    remove: insert,
    insert: remove,
    parentAbsent: missing,
  };
  return Buffer.from(next);
}
