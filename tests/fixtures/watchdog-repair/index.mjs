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

import { existsSync } from 'node:fs';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export function register(registry) {
  const stage = process.env.ARSI_TEST_WATCHDOG_PRIVATE_STAGE ?? 'initial';
  registry.registerOperation({
    id: 'test.repair-step',
    contract: registry.contract('contract.watchdog-step'),
    configSchema: {
      type: 'object',
      properties: { stage: { const: stage } },
      required: ['stage'],
    },
    async create(config) {
      return {
        async execute(input, ctx) {
          if (input.name === 'evaluate') {
            await appendFile(
              join(ctx.rootDirectory, 'attempts'),
              config.stage + '\n',
            );
            if (!existsSync(join(ctx.rootDirectory, 'ready')))
              throw new Error('Test service unavailable');
          }
          return { done: true };
        },
        async dispose() {},
      };
    },
  });
  registry.registerOperation({
    id: 'test.repair-agent',
    contract: registry.contract('contract.agent'),
    configSchema: { type: 'object' },
    async create() {
      return {
        async execute(input, ctx) {
          const directory = join(input.cwd, 'settings');
          const path = join(directory, 'recipe.yaml');
          const recipe = JSON.parse(await readFile(path, 'utf8'));
          if (recipe.id === 'schema') delete recipe.application;
          else if (recipe.bindings.step.config.stage === 'initial') {
            recipe.bindings.step.config.stage = 'repaired';
            await writeFile(
              join(directory, 'environment.json'),
              JSON.stringify({ ARSI_TEST_WATCHDOG_PRIVATE_STAGE: 'repaired' }),
            );
          } else recipe.policy.id = 'policy.watchdog-live';
          await writeFile(path, JSON.stringify(recipe));
          const artifactRef = await ctx.artifacts.capture(directory);
          return {
            text: JSON.stringify({
              decision: 'retry',
              reason: 'Test service will recover',
              actions: ['updated settings'],
              evidence: ['attempts'],
            }),
            snapshotRef: await ctx.artifacts.putJson({
              items: [{ artifactRef, reason: 'updated settings' }],
            }),
          };
        },
        async dispose() {},
      };
    },
  });
}
