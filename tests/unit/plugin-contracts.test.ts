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
import { join, resolve } from 'node:path';
import { stringify } from 'yaml';
import { Registry } from '../../src/runtime/registry/index.js';
import { createRuntime } from '../../src/runtime/context.js';
import { Recipe } from '../../src/runtime/loaders/recipe.js';
import { proposerContract } from '../../src/contracts/plugin-types/index.js';
import { proposerDefinition } from '../../src/plugins/proposer-agent/index.js';
import {
  RuntimeContext,
  type OperationDefinition,
} from '../../src/contracts/index.js';

test('implementations share a fixed public type and reject conflicting declarations or invalid output unions', async () => {
  const registry = new Registry();
  const definition: OperationDefinition = {
    id: 'test.proposer',
    contract: proposerContract,
    configSchema: { type: 'object' },
    async create() {
      return {
        async execute() {
          return {
            status: 'created',
            candidateRef: 'candidate',
            diffRef: null,
            rationale: 'Invalid created result',
          };
        },
        async dispose() {},
      };
    },
  };
  try {
    registry.registerOperation(definition);
    registry.registerOperation({ ...definition, id: 'test.other-proposer' });
    assert.equal(registry.get(definition.id).contract.id, proposerContract.id);
    assert.throws(
      () =>
        registry.registerOperation({
          ...definition,
          id: 'test.conflicting',
          contract: { ...proposerContract, output_schema: { type: 'string' } },
        }),
      /conflicting.*contract|contract.*conflict/i,
    );
    const context: RuntimeContext = new RuntimeContext().extend({
      experimentId: 'test',
      callId: 'test',
      bindingId: 'test',
      idempotencyKey: 'test',
      directory: '/unused',
      signal: new AbortController().signal,
      cleanup: new AbortController().signal,
    });
    const operation = await registry.get(definition.id).create({}, context);
    await assert.rejects(
      operation.execute(
        { parent: 'candidate', goal: 'Improve', evidenceRefs: [] },
        context,
      ),
      /output/,
    );
    await operation.dispose();
  } finally {
    await registry.dispose();
  }
});

test('wrong public types fail validation and actual startup before calls while another implementation is substitutable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-contract-'));
  const runtime = await createRuntime({ rootDirectory: root });
  try {
    const loaded = await Recipe.load(
      resolve('examples/harness/dsh-harness2/recipe.yaml'),
      runtime.registry,
    );
    const recipe = loaded.toJSON();
    recipe.reflection = {
      configFile: resolve('examples/harness/dsh-harness2/reflection.yaml'),
    };
    const bindings =
      recipe.bindings as import('../../src/contracts/index.js').JsonObject;
    bindings.invariantProposer = {
      plugin: 'memory.experience',
      config: {},
    };
    const path = join(root, 'recipe.yaml');
    await writeFile(path, stringify(recipe));
    await assert.rejects(
      Recipe.load(path, runtime.registry),
      /invariantProposer.*contract|contract.*invariantProposer/i,
    );
    await assert.rejects(
      runtime.manager.run(path, { id: 'wrong-type' }),
      /invariantProposer.*contract|contract.*invariantProposer/i,
    );
    assert.deepEqual(await runtime.manager.facts.list('calls'), []);
    runtime.registry.registerOperation({
      ...proposerDefinition,
      id: 'proposer.alternative',
    });
    bindings.invariantProposer = {
      plugin: 'proposer.alternative',
      config: {
        prompt: resolve('src/policies/harness2/prompts/invariant.md'),
        agentRef: 'agent',
      },
    };
    await writeFile(path, stringify(recipe));
    assert.equal(
      (await Recipe.load(path, runtime.registry)).bindings.invariantProposer
        ?.pluginId,
      'proposer.alternative',
    );
  } finally {
    await runtime.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('Policy requirements resolve registered contract IDs and report unknown IDs with binding context', async (t) => {
  const { Policy } = await import('../../src/runtime/policy/index.js');
  const registry = new Registry();
  t.after(() => registry.dispose());
  registry.registerContract(proposerContract);
  const definition = {
    schemaVersion: 'rsi.policy/v1',
    id: 'policy.contract-id',
    input_schema: { type: 'object' },
    output_schema: { type: 'object' },
    require: { editor: { contract: proposerContract.id } },
    async run() {
      return {};
    },
  };
  const policy = Policy.fromStrategy(definition, 'policy.ts', registry);
  assert.deepEqual(policy.requirements.editor, proposerContract);
  const custom = { ...proposerContract, id: 'contract.custom-proposer' };
  registry.registerContract(custom);
  const customDefinition = {
    ...definition,
    require: { editor: { contract: custom.id } },
  };
  const customPolicy = Policy.fromStrategy(
    customDefinition,
    'policy.ts',
    registry,
  );
  assert.deepEqual(customPolicy.requirements.editor, custom);
  const otherRegistry = new Registry();
  t.after(() => otherRegistry.dispose());
  otherRegistry.registerContract({
    ...custom,
    output_schema: { type: 'string' },
  });
  assert.notEqual(
    customPolicy.digest,
    Policy.fromStrategy(customDefinition, 'policy.ts', otherRegistry).digest,
    'compiled identity includes the resolved contract contents',
  );
  assert.throws(
    () =>
      Policy.fromStrategy(
        {
          ...definition,
          require: { editor: { contract: 'contract.unknown' } },
        },
        'policy.ts',
        registry,
      ),
    /require.editor.*Unknown contract.*contract.unknown/,
  );
  assert.throws(
    () =>
      Policy.fromStrategy(
        { ...definition, require: { editor: { contract: proposerContract } } },
        'policy.ts',
        registry,
      ),
    /require.editor.contract.*string/,
  );
});
