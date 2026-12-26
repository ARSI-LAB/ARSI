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

import type { JsonObject } from '../../../contracts/json.js';
import { object } from '../../../shared/json.js';
import { operations } from '../operations.js';
import { installation } from './registry.js';

// The native editor addresses stable IDs. Resolve positions against the captured file.
export function settingPermissions(
  name: string,
  fields: JsonObject,
  grants: Record<string, string[]>,
  text?: string,
) {
  const ids = new Map<string, string>();
  const config = installation(name).profile?.config;
  if (config) {
    if (!text)
      throw new TypeError('Missing captured configuration for ' + name);
    for (const { field, id } of config.fields(text))
      ids.set('/' + field.join('/'), id);
  } else {
    const { settings } = installation(name).homeFiles;
    for (const key of settings?.keys ?? [])
      ids.set('/' + key, 'settings/' + key);
  }
  const selected = Object.keys(fields).map((pointer) => {
    const id = ids.get(pointer);
    if (!id)
      throw new TypeError(
        'Unsupported native setting for ' + name + ': ' + pointer,
      );
    if (Object.hasOwn(grants, id) && !grants[id]!.includes('modify'))
      throw new TypeError('Conflicting native setting permissions for ' + id);
    return id;
  });
  if (!selected.length) throw new TypeError('Select explicit native fields');
  for (const id of selected) grants[id] ??= ['modify'];
}

export async function expandSwitches(
  name: string,
  root: string | undefined,
  editable: JsonObject,
) {
  const { profile, activation } = installation(name);
  if (root && profile?.registrationScope)
    return profile.registrationScope.expand(root, editable);
  for (const [role, items] of Object.entries(editable)) {
    if (!Array.isArray(items)) continue;
    for (const value of items) {
      if (typeof value === 'string') continue;
      const item = object(value);
      if (item.operations === undefined) continue;
      const toggles = operations(item.operations).some(
        (op) => op === 'enable' || op === 'disable',
      );
      if (toggles && (!root || !activation.includes(role)))
        throw new Error('No supported native switch for ' + name + ' ' + role);
    }
  }
  return { editable, removals: {} as Record<string, string> };
}
