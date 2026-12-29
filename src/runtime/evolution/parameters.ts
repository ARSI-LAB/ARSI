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

import type { JsonObject } from '../../contracts/index.js';
import { object } from '../../shared/json.js';
import { safeId } from '../storage/index.js';
// Historical revisions can contain a file of scalar parameter overrides.

export function parameterPath(binding: string): string {
  return 'parameters/' + safeId(binding) + '.json';
}

export function revisionParameterPaths(
  record: JsonObject,
  bindings?: ReadonlySet<string>,
): string[] {
  return Object.entries(object(record.targetRules ?? {}))
    .filter(
      ([binding, target]) =>
        (!bindings || bindings.has(binding)) &&
        (object(target).parameters !== undefined ||
          object(target).config !== undefined),
    )
    .map(([binding]) => parameterPath(binding));
}
