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

import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../policies/', import.meta.url));
const parameter = [join(root, 'parameter/search.ts')];

// Each directory owns its resources. Include only the shared sources it imports.
export const builtinPolicies: ReadonlyMap<
  string,
  { id: string; include?: readonly string[] }
> = new Map([
  [join(root, 'memory'), { id: 'policy.memory.dreaming' }],
  [join(root, 'harness2'), { id: 'policy.harness2' }],
  [join(root, 'greedy'), { id: 'policy.greedy' }],
  [join(root, 'wikiskill'), { id: 'policy.wikiskill' }],
  [join(root, 'gym-rsi'), { id: 'policy.gym-rsi' }],
  [join(root, 'operator-search'), { id: 'policy.operator-search' }],
  [
    join(root, 'parameter/grid'),
    { id: 'policy.parameter-grid', include: parameter },
  ],
  [
    join(root, 'parameter/optuna'),
    { id: 'policy.parameter-optuna', include: parameter },
  ],
  [
    join(root, 'parameter/agent'),
    { id: 'policy.parameter-agent', include: parameter },
  ],
  [join(root, 'gepa'), { id: 'policy.gepa' }],
]);
