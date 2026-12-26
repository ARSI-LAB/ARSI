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
import type { StrategyPermissions } from '../../contracts/runtime-evolution.js';
import { object } from '../../shared/json.js';

/** Describe the current draft without exposing configuration values or replaying Recipe ceilings. */
export function reflectionPermissions(
  plugins: JsonObject | null,
  manifest: JsonObject = {},
  strategy: StrategyPermissions = {},
  restore = false,
): JsonObject {
  const resources = Object.entries(manifest).map(([path, value]) => {
    const { kind, owners, changes, fields } = object(value);
    return {
      path,
      kind: kind!,
      owners: owners!,
      changes: changes!,
      ...(fields && { fields: Object.keys(object(fields)) }),
    };
  });
  return {
    resources,
    policy: !!strategy.policy,
    state: !!strategy.state,
    triggers: strategy.triggers ?? [],
    restore,
    plugins,
    officialEvaluation: 'immutable',
  };
}
