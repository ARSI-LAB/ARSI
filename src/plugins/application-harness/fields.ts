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
  OperationRejectedError,
  type JsonObject,
} from '../../contracts/index.js';
import { object } from '../../shared/json.js';
import { validateFields } from './field-validation.js';
import { installation } from './native/registry.js';
import type {
  ChangedFile,
  FileTree,
} from '../shared/file-application/target.js';

const decode = (text: string) => Buffer.from(text, 'base64').toString('utf8');

// A registration disappears together with the final file of its resource.
// Removing a single nested file does not grant access to its settings.
function pairedRemovals(
  changes: ChangedFile[],
  removals: Record<string, string>,
  tree: FileTree,
  prefix: string,
) {
  const dropped = [];
  for (const [relative, table] of Object.entries(removals)) {
    const base = prefix + relative;
    const matches = (path: string) =>
      base.endsWith('/') ? path.startsWith(base) : path === base;
    if (
      changes.some((c) => c.change === 'delete' && matches(c.path)) &&
      !Object.keys(tree).some(matches)
    )
      dropped.push(table);
  }
  return dropped;
}

export function verifyFields(
  scope: JsonObject | undefined,
  changes: ChangedFile[],
  removals: Record<string, string> = {},
  tree: FileTree = {},
  project = false,
  solver?: string,
) {
  const prefix = project ? 'resources/' : '';
  const caps =
    solver && Object.keys(removals).length ? installation(solver) : undefined;
  const adapter = caps?.profile?.registrationScope;
  if (Object.keys(removals).length && (!adapter || !caps?.nativeConfig))
    throw new OperationRejectedError('Unsupported native registration removal');
  const config = caps?.nativeConfig ? prefix + caps.nativeConfig : undefined;
  const dropped = pairedRemovals(changes, removals, tree, prefix);
  if (dropped.length && !changes.some((c) => c.path === config))
    throw new OperationRejectedError('Remove the matching native registration');
  for (const change of changes) {
    const rules = scope?.[change.path];
    const linked = change.path === config && Object.keys(removals).length > 0;
    if (!rules && !linked) continue;
    try {
      if (!change.before) throw new Error('Expected existing settings');
      const fields = rules ? { ...object(rules) } : {};
      const before = decode(change.before);
      if (!linked || !dropped.length) {
        if (!change.after) throw new Error('Expected a modification');
        validateFields(change.path, fields, before, decode(change.after));
        continue;
      }
      if (!adapter) throw new Error('Missing registration adapter');
      adapter.verify(
        change.path,
        fields,
        before,
        change.after === null ? null : decode(change.after),
        dropped,
      );
    } catch (error) {
      throw new OperationRejectedError(
        'Invalid or unauthorized settings in ' + change.path,
        { cause: error },
      );
    }
  }
}
