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

import { parseDocument } from 'yaml';
import { solverResourceFormat } from 'arsi-evaluator';
import { isDeepStrictEqual } from 'node:util';
import { OperationRejectedError } from '../../contracts/index.js';
import type {
  ChangedFile,
  FileTree,
} from '../shared/file-application/target.js';

// Only canonical resource IDs are accepted here. The Solver normalizes aliases
// in declarations before the editor ever sees the inventory.
export function activation(data?: string | null): Record<string, boolean> {
  if (data == null) return {};
  const text = new TextDecoder('utf8', { fatal: true }).decode(
    Buffer.from(data, 'base64'),
  );
  const doc = parseDocument(text, {
    schema: 'json',
    uniqueKeys: true,
    logLevel: 'silent',
  });
  const value = JSON.parse(text);
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    doc.errors.length ||
    doc.warnings.length ||
    !isDeepStrictEqual(doc.toJS({ maxAliasCount: 0 }), value) ||
    Object.entries(value).some(
      ([key, state]) =>
        !/^[a-zA-Z]+\/[a-zA-Z0-9][\w.-]*$/u.test(key) ||
        typeof state !== 'boolean',
    )
  )
    throw new TypeError('Invalid activation.json');
  return value;
}

export function switches(before?: string | null, after?: string | null) {
  const a = activation(before),
    b = activation(after);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .sort()
    .filter((id) => (a[id] ?? true) !== (b[id] ?? true))
    .map((id) => ({
      path: id,
      operation: b[id] === false ? 'disable' : 'enable',
      origin: 'user-provided',
    }));
}

export function verifyActivation(
  changes: ChangedFile[],
  grants: Record<string, string[]> | undefined,
  project: boolean,
  after?: FileTree,
  solver?: string,
) {
  const file = changes.find(
    (c) => c.path === (project ? 'resources/' : '') + 'activation.json',
  );
  if (!file) return;
  try {
    const previous = activation(file.before),
      next = activation(file.after);
    let removed = false;
    for (const id of new Set([
      ...Object.keys(previous),
      ...Object.keys(next),
    ])) {
      if (
        previous[id] === true &&
        next[id] === undefined &&
        after &&
        solver &&
        grants?.[id]?.includes('delete')
      ) {
        const location = solverResourceFormat.resourceLocation(solver, id);
        const base = (project ? 'resources/' : '') + location.path;
        const belongs = (path: string) =>
          location.directory ? path.startsWith(base + '/') : path === base;
        if (
          changes.some((c) => c.change === 'delete' && belongs(c.path)) &&
          !Object.keys(after).some(belongs)
        ) {
          removed = true;
          continue;
        }
      }
      if (
        previous[id] !== next[id] &&
        (previous[id] ?? true) === (next[id] ?? true)
      )
        throw new TypeError('Do not rewrite an unchanged activation entry');
    }
    const edits = switches(file.before, file.after);
    if (
      (!edits.length && !removed) ||
      edits.some(({ path, operation }) => !grants?.[path]?.includes(operation))
    )
      throw new TypeError('No matching permission');
  } catch (error) {
    throw new OperationRejectedError(
      'Invalid or unauthorized resource activation',
      { cause: error },
    );
  }
}
