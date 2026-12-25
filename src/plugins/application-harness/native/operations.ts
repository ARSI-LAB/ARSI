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

import type { Change } from './transaction.js';

type Operation = 'create' | 'modify' | 'delete' | 'enable' | 'disable';
export interface DeliverySelection {
  operations?: Record<string, readonly Operation[]>;
  only?: string[];
  allowRemoval?: string[];
}

export function operation(change: Change): Operation {
  if (change.switch) return change.switch;
  if (change.before === null) return 'create';
  if (change.after === null) return 'delete';
  if (change.field?.at(-1) === 'enabled')
    return change.after === 'true' ? 'enable' : 'disable';
  return 'modify';
}

// A short plugin ID is accepted only after checking the installed namespace.
export function permits(
  input: DeliverySelection,
  id: string,
  action: Operation,
  alias?: string,
) {
  const grants = input.operations;
  if (!grants) return false;
  const ids = [id, ...(alias ? [alias] : [])].filter((key) =>
    Object.hasOwn(grants, key),
  );
  if (ids.length !== 1) return false;
  const allowed = grants[ids[0]!]!;
  return Array.isArray(allowed) && allowed.includes(action);
}

export function authorize(
  input: DeliverySelection,
  changes: Change[],
  alias?: (id: string) => string | undefined,
) {
  for (const change of changes) {
    const id = change.id;
    const alt = alias?.(id);
    const action = operation(change);
    if (input.operations !== undefined && !permits(input, id, action, alt))
      throw new TypeError(
        'Unauthorized native operation ' + action + ': ' + id,
      );
    if (
      action === 'delete' &&
      !input.allowRemoval?.some((value) => value === id || value === alt)
    )
      throw new TypeError('Removal requires separate permission: ' + id);
    if (
      action === 'create' &&
      !input.only?.some((value) => value === id || value === alt)
    )
      throw new TypeError('Creation requires explicit selection: ' + id);
  }
}
