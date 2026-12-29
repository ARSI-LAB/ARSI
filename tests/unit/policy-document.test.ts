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

import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readPolicyDocument } from '../../src/runtime/loaders/document.js';
import { object } from '../../src/shared/json.js';
test('policy documents resolve nested local references relative to their files and reject cycles', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'rsi-doc-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, 'schemas'));
  await writeFile(join(directory, 'schemas', 'value.yaml'), 'type: integer\n');
  await writeFile(
    join(directory, 'schemas', 'input.yaml'),
    'type: object\nproperties:\n  count:\n    $ref: value.yaml\n',
  );
  const path = join(directory, 'definition.yaml');
  await writeFile(
    path,
    JSON.stringify({
      input_schema: { $ref: 'schemas/input.yaml' },
      output_schema: { $ref: 'schemas/input.yaml#/properties/count' },
      output: 1,
    }),
  );
  const compiled = object(await readPolicyDocument(path));
  assert.deepEqual(compiled.input_schema, {
    type: 'object',
    properties: { count: { type: 'integer' } },
  });
  assert.deepEqual(compiled.output_schema, { type: 'integer' });
  await writeFile(
    join(directory, 'schemas', 'value.yaml'),
    '$ref: input.yaml\n',
  );
  await assert.rejects(
    readPolicyDocument(path),
    /Cyclic or deep document reference/,
  );
});
