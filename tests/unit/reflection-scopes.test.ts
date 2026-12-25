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

import { unusedApplicationActions } from '../helpers/application.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { defineContract } from '../../src/contracts/index.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { Recipe } from '../../src/runtime/loaders/recipe.js';
import { Policy } from '../../src/runtime/policy/index.js';

test('Policy bindings cannot select registered Policies as child plugins', async (t) => {
  const registry = new Registry();
  t.after(() => registry.dispose());
  registry.registerApplication({
    id: 'application.test',
    actions: unusedApplicationActions,
    configSchema: { type: 'object' },
    async create() {
      throw new Error('Assembly must not create instances');
    },
  });
  registry.registerContract(
    defineContract({
      id: 'contract.child',
      input_schema: { type: 'object' },
      output_schema: { type: 'object' },
    }),
  );
  registry.registerPolicy('policy.child', '/unread-child.yaml');
  const policy = new Policy(
    {
      schemaVersion: 'rsi.policy/v1',
      id: 'policy.parent',
      input_schema: { type: 'object' },
      output_schema: true,
      require: { child: { contract: 'contract.child' } },
      defaults: { bindings: { child: { plugin: 'policy.child' } } },
      steps: [],
      output: null,
    },
    { contracts: registry },
  );
  await assert.rejects(
    Recipe.fromJSON(
      {
        schemaVersion: 'rsi.recipe/v1',
        id: 'recipe.parent',
        application: { plugin: 'application.test' },
        policy: { id: policy.id },
      },
      registry,
      { policy },
    ),
    /Unknown plugin policy.child/,
  );
});
