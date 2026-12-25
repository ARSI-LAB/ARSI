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
import { parseConfig } from './config.js';
import { codexTable, serverSettings } from '../format.js';
import type { Change } from '../transaction.js';
import { readBlock, updateBlock } from '../native-block.js';

export function isRegistration(field: string[]) {
  return field.length === 2 && ['plugins', 'mcp_servers'].includes(field[0]!);
}

function parent(config: Record<string, unknown>, field: string[]) {
  return field
    .slice(0, -1)
    .reduce((root, key) => codexTable(root, key), config);
}

export function readSetting(bytes: Buffer, field: string[]) {
  if (isRegistration(field)) return readBlock(parseConfig(bytes), field);
  return (
    JSON.stringify(parent(parseConfig(bytes), field)[field.at(-1)!]) ?? null
  );
}

// Test each matching assignment against the parsed document. Rewriting all TOML
// would discard comments and quoting, and would touch unrelated private fields.
function updateSetting(bytes: Buffer, change: Change) {
  const field = change.field!;
  const expected = parseConfig(bytes);
  if (isRegistration(field))
    return updateBlock(bytes.toString('utf8'), expected, change, (text) =>
      parseConfig(Buffer.from(text)),
    );
  const key = field.at(-1)!;
  parent(expected, field)[key] = JSON.parse(change.after!);
  const source = bytes.toString('utf8');
  const literal = change.restore ?? change.after!;
  const lines = source.split('\n');
  for (const [index, line] of lines.entries()) {
    const parts =
      /^([ \t]*([a-zA-Z0-9_]+)[ \t]*=[ \t]*)("(?:\\.|[^"\\])*"|'[^']*'|\[[^#\r\n]*\]|[^# \t\r]+)([ \t]*(?:#.*)?\r?)$/u.exec(
        line,
      );
    if (!parts || parts[2] !== key) continue;
    const replaced = lines
      .map((line, i) => (i === index ? parts[1]! + literal + parts[4]! : line))
      .join('\n');
    try {
      const output = Buffer.from(replaced);
      if (isDeepStrictEqual(parseConfig(output), expected)) {
        change.restore = parts[3]!;
        return output;
      }
    } catch {
      // A matching line may be part of another table or a multiline value.
    }
  }
  throw new TypeError(
    'Cannot safely edit Codex field ' +
      field.join('.') +
      '. Use a simple single-line assignment.',
  );
}

export const codexFields = {
  read: readSetting,
  update: updateSetting,
  conflict(bytes: Buffer, field: string[]) {
    if (field[0] !== 'mcp_servers' || isRegistration(field)) return false;
    // Private headers must never follow a changed server URL.
    const server = parent(parseConfig(bytes), field);
    return Object.keys(server).some(
      (key) => ![...serverSettings, 'url'].includes(key),
    );
  },
};
