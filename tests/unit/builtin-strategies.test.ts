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
import { posix } from 'node:path';
import { readStrategyFiles } from '../../src/runtime/loaders/strategy-files.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { Policy } from '../../src/runtime/policy/policy.js';
import { registerBuiltins } from '../../src/runtime/builtins.js';

test('each built-in search Strategy loads with its declared ID and contracts', async (t) => {
  const registry = new Registry();
  t.after(() => registry.dispose());
  await registerBuiltins(registry);
  for (const name of [
    'greedy',
    'harness2',
    'gepa',
    'wikiskill',
    'gym-rsi',
    'parameter-agent',
    'parameter-grid',
    'parameter-optuna',
    'operator-search',
  ]) {
    const id = 'policy.' + name;
    const policy = await Policy.load(registry.policy(id), registry);
    assert.equal(policy.id, id);
    assert.equal(policy.strategy, true);
    assert.ok(Object.keys(policy.requirements).length);
  }
});

test('built-in snapshots exclude other strategies’ search code and prompts', async (t) => {
  const registry = new Registry();
  t.after(() => registry.dispose());
  await registerBuiltins(registry);
  for (const id of registry.catalog().policies) {
    const { entry, tree } = await readStrategyFiles(registry.policy(id));
    const directory = posix.dirname(entry);
    const outside = tree.files
      .map((file) => file.path)
      .filter((path) => posix.relative(directory, path).startsWith('../'));
    if (id === 'policy.memory.dreaming') assert.deepEqual(outside, []);
    else if (id.startsWith('policy.parameter-'))
      assert.deepEqual(outside, ['parameter/search.ts', 'shared.ts']);
    else assert.deepEqual(outside, ['shared.ts'], id);
    if (id === 'policy.gym-rsi' || id === 'policy.wikiskill') {
      const paths = tree.files.map((file) => file.path);
      assert.ok(paths.includes(posix.join(directory, 'skill-search.ts')));
      assert.ok(paths.includes(posix.join(directory, 'proposer.md')));
    }
  }
});
