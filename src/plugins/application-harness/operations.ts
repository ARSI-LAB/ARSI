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

import { object, strings } from '../../shared/json.js';

const actions = ['create', 'modify', 'delete', 'enable', 'disable'] as const;
type Operation = (typeof actions)[number];

export function operations(value: unknown) {
  const list = strings(value, 'operations');
  if (
    !list.length ||
    list.length !== new Set(list).size ||
    !list.every((v): v is Operation => actions.some((action) => v === action))
  )
    throw new Error('Expected unique operations from ' + actions.join(', '));
  return list;
}

export function deliveryGrants(value: unknown) {
  return Object.fromEntries(
    Object.entries(object(value)).map(([key, list]) => [key, operations(list)]),
  );
}
