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

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseOptunaConfig,
  validateParameters,
} from '../../src/plugins/proposer-optuna/schema.js';
import { runOptunaWorker } from '../../src/plugins/proposer-optuna/worker.js';
import { object } from '../../src/shared/json.js';

test('real Optuna float samples pass TypeScript step validation', async () => {
  const config = parseOptunaConfig({
    path: 'tuning.json',
    python: { executable: process.env.RSI_OPTUNA_PYTHON ?? 'python3' },
    sampler: { type: 'tpe', seed: 42 },
    searchSpace: [
      { name: 'x', distribution: 'float', low: 0.1, high: 0.9, step: 1e-9 },
    ],
  });
  const response = await runOptunaWorker(
    config,
    {
      action: 'suggest',
      sampler: object(config.sampler),
      constraintHandling: config.constraintHandling,
      searchSpace: config.searchSpace,
      history: [],
    },
    new AbortController().signal,
  );
  assert.doesNotThrow(() =>
    validateParameters(object(response.parameters), config.searchSpace),
  );
});
