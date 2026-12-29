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
import { join } from 'node:path';
import test from 'node:test';
import type { JsonObject } from '../../src/contracts/index.js';
import { piDefinition } from '../../src/plugins/agent-pi/index.js';
import { codexDefinition } from '../../src/plugins/agent-codex/index.js';
import {
  assertServiceAuthority,
  serviceGrants,
} from '../../src/runtime/evolution/strategy-services.js';
import { Recipe } from '../../src/runtime/loaders/recipe.js';
import type { Registry } from '../../src/runtime/registry/index.js';
import { registerStrategyPlugin } from '../../src/runtime/registry/strategy-plugin.js';
import { managerFixture } from '../helpers/manager-fixture.js';

test('R0 authorizes reuse of managed services without new credentials, endpoints or cross-service combinations', async (t) => {
  let registry!: Registry;
  const first = { base_url: '${MODEL_ENDPOINT}', api_key: '${MODEL_API_KEY}' };
  const second = {
    base_url: 'https://second.invalid',
    api_key: '${SECOND_KEY}',
  };
  const fixture = await managerFixture(async () => ({}), {
    register(services) {
      registry = services;
      services.registerOperation(piDefinition);
      services.registerOperation(codexDefinition);
    },
    config: { services: { a: first, b: second } },
    bindings: {
      model: { plugin: piDefinition.id, config: {} },
      command: { plugin: codexDefinition.id, config: {} },
    },
  });
  t.after(fixture.dispose);
  const recipe = await Recipe.load(
    join(fixture.manager.rootDirectory, 'recipe.yaml'),
    registry,
  );
  const view = recipe.localRegistry!;
  t.after(() => view.dispose());
  const model = recipe.bindings.model!.toJSON();
  const command = recipe.bindings.command!.toJSON();
  const driver = recipe.bindings.driver!.toJSON();
  const check = (binding: typeof model) =>
    assertServiceAuthority(serviceGrants(recipe), { renamed: binding }, view);
  check({
    ...model,
    config: { ...model.config, model: 'alternate', timeoutMs: 20000 },
  });
  check({
    ...driver,
    config: { services: { selected: { ...second, model: 'alternate' } } },
  });
  check({ ...command, config: { ...command.config, timeoutMs: 1234 } });
  const changes: JsonObject[] = [
    { base_url: 'https://changed.invalid' },
    { api_key: '${UNAPPROVED_KEY}' },
    { model: '${UNAPPROVED_KEY}' },
  ];
  for (const change of changes)
    assert.throws(
      () => check({ ...model, config: { ...model.config, ...change } }),
      /protected managed service/,
    );
  assert.throws(
    () =>
      check({
        ...driver,
        config: { services: { a: { ...first, api_key: second.api_key } } },
      }),
    /protected managed service/,
  );
  assert.throws(
    () =>
      check({
        ...command,
        config: {
          ...command.config,
          options: ['--config', 'model_provider=other'],
        },
      }),
    /protected managed service/,
  );
  const plugin = 'local.helper.0123456789abcdef';
  const release = registerStrategyPlugin(
    view,
    plugin,
    {
      execute() {
        return {};
      },
    },
    'source',
  );
  try {
    check({
      plugin,
      config: { endpoint: 'custom', api_key: '${LOCAL_VALUE}' },
    });
  } finally {
    release();
  }
});
