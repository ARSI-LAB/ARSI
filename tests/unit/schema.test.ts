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
import { parseConfig } from '../../src/shared/schema.js';
import type { JsonSchema } from '../../src/contracts/index.js';

const configSchema: JsonSchema = {
  type: 'object',
  properties: {
    limit: { type: 'integer', minimum: 1, default: 24 },
    options: {
      type: 'object',
      properties: {
        mode: { enum: ['execution', 'summary'], default: 'execution' },
      },
      additionalProperties: false,
    },
  },
  required: ['options'],
  additionalProperties: false,
};
type Config = { limit: number; options: { mode: 'execution' | 'summary' } };

test('config parsing fills defaults without mutating caller-owned nested data', () => {
  const raw = { options: {} };
  const config = parseConfig<Config>(configSchema, raw, 'test config');
  assert.deepEqual(config, { limit: 24, options: { mode: 'execution' } });
  assert.deepEqual(raw, { options: {} });
});

test('config parsing rejects missing fields, invalid values and unknown fields', () => {
  for (const raw of [
    {},
    { options: {}, limit: 0 },
    { options: { mode: 'invalid' } },
    { options: {}, typo: true },
  ]) {
    assert.throws(
      () => parseConfig<Config>(configSchema, raw, 'test config'),
      /test config:/,
    );
  }
});
