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
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { parse, stringify } from 'yaml';
import {
  agentbenchContract,
  agentContract,
  proposerContract,
  type OperationDefinition,
} from '../../src/contracts/index.js';
import { artifactSelectorDefinition } from '../../src/plugins/selector-artifacts/index.js';
import { object, string } from '../../src/shared/json.js';
import {
  managerFixture,
  measurementFixture,
} from '../helpers/manager-fixture.js';

test('Harness² reports exhausted anonymous selection and delivers the independent task', async (t) => {
  const measurements = new Map<string, string>();
  const evaluator: OperationDefinition = {
    id: 'test.harness-evaluator',
    contract: agentbenchContract,
    configSchema: {},
    async create() {
      return {
        async execute(value, context) {
          const request = object(value);
          assert.ok(Array.isArray(request.taskIds));
          const ref = await context.recordMeasurement({
            ...(await measurementFixture(context)),
            candidateRef: string(request.candidateRef),
          });
          measurements.set(string(request.taskIds[0]), ref);
          return { measurementRef: ref };
        },
        async dispose() {},
      };
    },
  };
  const proposer: OperationDefinition = {
    id: 'test.harness-proposer',
    contract: proposerContract,
    configSchema: {},
    async create() {
      return {
        async execute(value) {
          return {
            status: 'no-change',
            candidateRef: string(object(value).parent),
            diffRef: null,
            rationale: 'Keep the baseline for this test.',
          };
        },
        async dispose() {},
      };
    },
  };
  let rounds = 0;
  const agent: OperationDefinition = {
    id: 'test.harness-agent',
    contract: agentContract,
    configSchema: {},
    async create() {
      return {
        async execute(_request, context) {
          if (++rounds <= 4) return { text: 'I compared the deliverables.' };
          await context.callAgentTool('select', { label: 0 });
          return { text: 'The delivery meets the rubric.' };
        },
        async dispose() {},
      };
    },
  };
  const policyDirectory = resolve('src/policies/harness2');
  const proposerBinding = () => ({ plugin: proposer.id, config: {} });
  const fixture = await managerFixture(async () => ({}), {
    plugins: [agent, proposer, evaluator, artifactSelectorDefinition],
    bindings: {
      agent: { plugin: agent.id, config: {} },
      composer: proposerBinding(),
      domainProposer: proposerBinding(),
      invariantProposer: proposerBinding(),
      evaluator: { plugin: evaluator.id, config: {} },
      selector: {
        plugin: artifactSelectorDefinition.id,
        config: {
          agentRef: 'agent',
          prompt: join(policyDirectory, 'prompts/select-delivery.md'),
        },
      },
    },
    register(registry) {
      registry.registerPolicy('policy.harness2', policyDirectory);
    },
  });
  t.after(fixture.dispose);
  const recipePath = join(fixture.manager.rootDirectory, 'recipe.yaml');
  const recipe = object(parse(await readFile(recipePath, 'utf8')));
  delete object(recipe.bindings).driver;
  recipe.memory = false;
  recipe.reflection = false;
  recipe.policy = { id: 'policy.harness2' };
  object(recipe.policy).config = {
    dataset: { taskIds: ['unselected', 'selected'] },
  };
  await writeFile(recipePath, stringify(recipe));

  const experiment = await fixture.run();
  assert.equal(experiment.status, 'succeeded');
  assert.equal(rounds, 5);
  const output = object(experiment.output);
  assert.ok(Array.isArray(output.deliveries));
  assert.equal(output.deliveries.length, 1);
  const delivery = object(output.deliveries[0]);
  assert.equal(delivery.measurementRef, measurements.get('selected'));
  const decision = object(
    await fixture.manager
      .artifactsFor(String(experiment.id))
      .readJson(string(delivery.decisionRef)),
  );
  assert.equal(decision.reason, 'The delivery meets the rubric.');
  assert.ok(Array.isArray(output.missingDeliveries));
  assert.equal(output.missingDeliveries.length, 1);
  const missing = object(output.missingDeliveries[0]);
  assert.equal(missing.taskId, 'unselected');
  assert.match(
    string(missing.reason),
    /incomplete after 3 supplements.*Call select/,
  );
});
