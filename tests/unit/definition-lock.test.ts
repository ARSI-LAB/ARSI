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
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applicationContract,
  type ApplicationInput,
  type ApplicationOutput,
  type Operation,
  defineContract,
} from '../../src/contracts/index.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { Manager } from '../../src/runtime/manager/index.js';
import { object, string } from '../../src/shared/json.js';

test('resume reads the saved Strategy and resources even after source edits', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-locked-definition-'));
  const registry = new Registry();
  const manager = new Manager({ rootDirectory: root, registry });
  t.after(async () => {
    await manager.dispose();
    await registry.dispose();
    await rm(root, { recursive: true, force: true });
  });
  let initializations = 0;
  let calls = 0;
  registry.registerOperation({
    id: 'application.test',
    configSchema: { type: 'object' },
    contract: applicationContract,
    async create(): Promise<Operation<ApplicationInput, ApplicationOutput>> {
      return {
        async execute(input) {
          if (input.action === 'initialize') {
            initializations++;
            return {
              action: 'initialize',
              target: {},
              capabilities: [],
              initialCandidateRef: 'baseline',
            };
          }
          throw Error('Unexpected Application action');
        },
        async dispose() {},
      };
    },
  });
  registry.registerOperation({
    id: 'reader',
    contract: defineContract({
      id: 'contract.reader',
      input_schema: { type: 'object' },
      output_schema: { type: 'string' },
    }),
    configSchema: {
      type: 'object',
      properties: { 'prompt/source': { type: 'string', 'x-rsi-path': 'file' } },
      required: ['prompt/source'],
      additionalProperties: false,
    },
    async create(config) {
      return {
        async execute(_input, ctx) {
          calls++;
          assert.equal(Reflect.get(ctx, 'phase'), undefined);
          return readFile(string(config['prompt/source']), 'utf8');
        },
        async dispose() {},
      };
    },
  });
  const prompt = join(root, 'prompt.md');
  const policy = join(root, 'policy.ts');
  const recipe = join(root, 'recipe.yaml');
  await writeFile(prompt, 'locked original');
  await writeFile(
    policy,
    `
    import {definePolicy} from 'arsi/policy';
    export default definePolicy({
      id: 'policy.locked',
      require:{reader:'contract.reader'},
      defaults:{bindings:{reader:{plugin:'reader',config:{'prompt/source':'./prompt.md'}}}},
      async run(ctx){
        if(!ctx.state.first){
          ctx.state.first=await ctx.invoke('reader',{});
          await ctx.checkpoint();
          throw new Error('pause after saved state');
        }
        return {first:ctx.state.first,second:await ctx.invoke('reader',{})};
      }
    });
  `,
  );
  registry.registerPolicy('policy.locked', root);
  await writeFile(
    recipe,
    JSON.stringify({
      schemaVersion: 'rsi.recipe/v1',
      watchdog: false,
      memory: false,
      reflection: false,
      id: 'recipe.locked',
      application: { plugin: 'application.test' },
      policy: { id: 'policy.locked' },
    }),
  );
  await assert.rejects(
    manager.run(recipe, { id: 'locked' }),
    /pause after saved state/,
  );
  await manager.facts.write('experiments', 'locked', {
    ...(await manager.get('locked')),
    startedAt: new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString(),
  });
  await writeFile(prompt, 'updated source');
  await writeFile(policy, 'throw new Error("Unexpected source reload")');
  const restored = await manager.run(recipe, { id: 'locked', resume: true });
  assert.deepEqual(restored.output, {
    first: 'locked original',
    second: 'locked original',
  });
  assert.equal(calls, 2);
  assert.equal(initializations, 1);
  const lock = await manager.facts.read('definitions', 'locked');
  await manager.facts.write('definitions', 'locked', {
    ...lock,
    recipe: { ...object(lock.recipe), id: 'tampered' },
  });
  await assert.rejects(
    manager.run(recipe, { id: 'locked', resume: true }),
    /digest mismatch/,
  );
});

test('resource URLs exclude Windows drive paths while preserving actual URL schemes', async () => {
  const { isResourceUrl } = await import('../../src/shared/paths.js');
  for (const local of [
    'C:/data/prompt.md',
    'D:\\data\\prompt.md',
    '/data/prompt.md',
    './prompt.md',
    '\\\\host\\share\\prompt.md',
  ])
    assert.equal(isResourceUrl(local), false, local);
  for (const remote of [
    'https://example.test/data',
    'file:///tmp/data',
    'artifact:abc',
  ])
    assert.equal(isResourceUrl(remote), true, remote);
});
