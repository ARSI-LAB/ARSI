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

import { readFile, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { operations } from '../../operations.js';
import { validateFields } from '../../field-validation.js';
import { isDeepStrictEqual } from 'node:util';
import { parse, stringify } from 'smol-toml';
import type { JsonObject } from '../../../../contracts/json.js';
import { object, string } from '../../../../shared/json.js';
import type { Installation } from '../adapter.js';

async function capturedConfig(root: string) {
  for (const part of ['', 'native', 'native/config.toml']) {
    const path = join(root, part);
    const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    });
    if (!info) return {};
    if (
      info.isSymbolicLink() ||
      (part === 'native/config.toml'
        ? !info.isFile() || info.nlink !== 1
        : !info.isDirectory())
    )
      throw new Error('Expected a local, unlinked Codex capture');
  }
  return object(
    structuredClone(
      parse(await readFile(join(root, 'native/config.toml'), 'utf8')),
    ),
  );
}

// Project switches onto authorized leaves of a captured native document.
// A one-way permission cannot reverse an earlier round's change.
export async function expandSwitches(root: string, scope: JsonObject) {
  const editable = structuredClone(scope);
  const toggles: JsonObject = {};
  const removals: Record<string, string> = {};
  let doc: JsonObject | undefined;
  for (const [role, items] of Object.entries(editable)) {
    if (!Array.isArray(items)) continue;
    for (const value of items) {
      if (typeof value === 'string') continue;
      const item = object(value);
      if (item.operations === undefined) continue;
      const ops = operations(item.operations);
      const toggle = ops.includes('enable') || ops.includes('disable');
      const removal = ops.includes('delete') && item.include === undefined;
      if (!toggle && !removal) continue;
      if (!['plugins', 'mcpServers'].includes(role)) {
        if (toggle)
          throw new Error('No supported native switch for codex ' + role);
        continue;
      }
      const id = string(item.name);
      const table = role === 'plugins' ? 'plugins' : 'mcp_servers';
      doc ??= await capturedConfig(root);
      const states = object(doc[table] ?? {});
      const keys = Object.keys(states).filter(
        (key) =>
          key === id || (table === 'plugins' && key.split('@')[0] === id),
      );
      if (removal && keys.length) {
        if (
          keys.length !== 1 ||
          (table === 'plugins' && keys[0] !== id + '@arsi-local')
        )
          throw new Error(
            'Only unambiguous local registrations can be removed. For existing marketplace plugins select specific files or disable the plugin.',
          );
        removals[
          role === 'plugins' ? 'plugins/' + id + '/' : 'mcp/' + id + '.json'
        ] = table + '/' + keys[0];
      }
      if (!toggle) continue;
      if (
        keys.length !== 1 ||
        typeof object(states[keys[0]]).enabled !== 'boolean'
      )
        throw new Error(
          'Capture exactly one explicit enabled setting for ' + id,
        );
      const pointer = '/' + table + '/' + keys[0] + '/enabled';
      if (Object.hasOwn(toggles, pointer))
        throw new Error('Duplicate switch ' + id);
      toggles[pointer] = {
        type: 'boolean',
        values: ops
          .filter((v) => v === 'enable' || v === 'disable')
          .map((v) => v === 'enable'),
      };
    }
  }
  if (Object.keys(toggles).length) {
    const native = object(editable.nativeConfig ?? {});
    const fields = object(native.fields ?? {});
    if (Object.keys(toggles).some((p) => Object.hasOwn(fields, p)))
      throw new Error('Switch already authorized in nativeConfig.fields');
    editable.nativeConfig = { ...native, fields: { ...fields, ...toggles } };
  }
  return { editable, removals };
}

export function settingPermissions(
  fields: JsonObject,
  grants: Record<string, string[]>,
) {
  const needed = new Map<string, Set<string>>();
  for (const [pointer, rule] of Object.entries(fields)) {
    const [group, key, leaf] = pointer.slice(1).split('/');
    if (!key && ['plugins', 'mcp_servers'].includes(group))
      throw new Error('Select an individual registration field');
    const id =
      group === 'plugins'
        ? 'plugins/' + key.split('@')[0]
        : group === 'mcp_servers'
          ? 'mcpServers/' + key
          : 'settings/' + pointer.slice(1).replaceAll('/', '.');
    const permissions = needed.get(id) ?? new Set<string>();
    needed.set(id, permissions);
    if (
      leaf === 'enabled' &&
      (group === 'plugins' || group === 'mcp_servers')
    ) {
      const values = object(rule).values;
      const ops = ['enable', 'disable'].filter(
        (v) => !Array.isArray(values) || values.includes(v === 'enable'),
      );
      for (const op of ops) permissions.add(op);
    } else permissions.add('modify');
  }
  for (const [id, permissions] of needed) {
    const ops = [...permissions].sort();
    if (Object.hasOwn(grants, id) && ops.some((op) => !grants[id].includes(op)))
      throw new Error('Setting requires explicit operations for ' + id);
    grants[id] ??= ops;
  }
}

export const registrationScope: Installation['registrationScope'] = {
  roles: ['plugins', 'mcpServers'],
  expand: expandSwitches,
  verify(path, fields, before, after, dropped) {
    const original = object(structuredClone(parse(before)));
    const result = after === null ? {} : object(structuredClone(parse(after)));
    for (const table of dropped) {
      const [group, key] = table.split('/');
      const entries = object(original[group]);
      if (
        !Object.hasOwn(entries, key) ||
        Object.hasOwn(object(result[group] ?? {}), key)
      )
        throw new Error('Expected matching registration removal');
      delete entries[key];
      if (!Object.keys(entries).length) delete original[group];
      for (const pointer of Object.keys(fields))
        if (pointer.startsWith('/' + table + '/')) delete fields[pointer];
    }
    if (Object.keys(fields).length)
      validateFields(path, fields, stringify(original), stringify(result));
    else if (!isDeepStrictEqual(original, result))
      throw new Error('Protected setting changed');
  },
  authorize(path, native, entries, protectedPaths, removals, grants) {
    if (Object.keys(removals).length) {
      if (protectedPaths.includes(path))
        throw new Error(
          'Registration removal conflicts with protected native settings',
        );
      const description =
        ' Remove the entire matching TOML table if and only if you remove the corresponding resource completely. Delete an empty config file. Preserve all unrelated settings. ' +
        JSON.stringify(removals);
      const entry = entries.find((item) => item.path === path);
      if (entry) {
        entry.changes = ['modify', 'delete'];
        entry.description = String(entry.description) + description;
      } else
        entries.push({
          kind: 'file',
          path,
          description,
          changes: ['modify', 'delete'],
        });
    }
    if (native) settingPermissions(object(native), grants);
  },
};
