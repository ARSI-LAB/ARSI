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
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Registry } from '../../src/runtime/registry/index.js';
import { agentbenchDefinition } from '../../src/plugins/evaluator-agentbench/index.js';
import { graderDigest } from '../../src/runtime/loaders/trust.js';
import { protocol } from '../helpers/official-evaluation.js';
test('E03 P05 changing bytes at a fixed local Office dataset URI invalidates official grading identity', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'office-identity-'));
  const registry = new Registry();
  registry.registerOperation(agentbenchDefinition);
  t.after(async () => {
    await registry.dispose();
    await rm(folder, { recursive: true, force: true });
  });
  const p = protocol();
  p.evaluator = {
    plugin: 'evaluator.agentbench',
    config: {
      benchmark: {
        name: 'workbuddy',
        scenario: 'office',
        config: { dataset: 'test', source: { kind: 'local', path: folder } },
      },
    },
  };
  const file = join(folder, 'dataset.toml');
  await writeFile(file, 'original');
  const before = await graderDigest(p, registry);
  await writeFile(file, 'modified');
  assert.notEqual(await graderDigest(p, registry), before);
});
