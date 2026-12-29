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

import { initializeEmptyApplication } from '../helpers/application.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  applicationContract,
  type ApplicationInput,
  type ApplicationOutput,
  type Operation,
  agentContract,
  defineContract,
  type JsonObject,
} from '../../src/contracts/index.js';
import { createRuntime } from '../../src/runtime/context.js';
import { object, string } from '../../src/shared/json.js';
import { measurementFixture } from '../helpers/manager-fixture.js';
test('a subsequent Proposer uses the prompt activated by Reflection', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'rsi-reflection-use-'));
  const runtime = await createRuntime({ rootDirectory: directory });
  t.after(async () => {
    await runtime.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  const { registry, manager } = runtime;
  await writeFile(join(directory, 'propose.md'), 'Propose carefully.');
  let generated = 0;
  const prompts: string[] = [];
  registry.registerOperation({
    id: 'usage.application',
    configSchema: { type: 'object' },
    contract: applicationContract,
    async create(): Promise<Operation<ApplicationInput, ApplicationOutput>> {
      return {
        async execute(input, context) {
          if (input.action === 'initialize') {
            return initializeEmptyApplication(input, context);
          }
          if (input.action === 'validate') {
            return { action: 'validate' };
          }
          if (input.action === 'commit') {
            return {
              action: 'commit',
              status: 'no-change',
              candidateRef: input.parentCandidateRef,
              diffRef: null,
            };
          }
          throw Error('Unexpected Application action');
        },
        async dispose() {},
      };
    },
  });
  const observationContract = defineContract({
    id: 'contract.usage-observer',
    input_schema: { type: 'object', required: ['candidateRef'] },
    output_schema: { type: 'object', required: ['measurementRef'] },
  });
  registry.registerOperation({
    id: 'usage.observer',
    contract: observationContract,
    configSchema: { type: 'object' },
    async create() {
      return {
        async execute(input, context) {
          const measurement = await measurementFixture(context);
          measurement.candidateRef = object(input).candidateRef!;
          measurement.evaluator = {
            pluginId: 'usage.observer',
            implementationDigest: 'test',
          };
          return {
            measurementRef: await context.recordMeasurement(measurement),
          };
        },
        async dispose() {},
      };
    },
  });
  registry.registerOperation({
    id: 'usage.agent',
    contract: agentContract,
    configSchema: { type: 'object' },
    async create() {
      return {
        async execute(raw, context): Promise<JsonObject> {
          const request = object(raw);
          if (string(request.message).includes('Improve the Proposer prompt')) {
            generated++;
            const metadata = object(
              JSON.parse(
                await readFile(
                  join(string(request.cwd), 'context/input.json'),
                  'utf8',
                ),
              ),
            );
            assert.equal(
              'permissions' in object(metadata.editConstraints),
              false,
            );
            await writeFile(
              join(string(request.cwd), 'candidate/propose.md'),
              'Verify applicability first.',
            );
            for (const name of [
              'diffStrategy',
              'checkStrategy',
              'submitStrategy',
            ]) {
              const status = object(await context.callAgentTool(name, {}));
              assert.equal(status.ok, true, JSON.stringify(status));
            }
            return { text: 'Clarify the verification step' };
          }
          prompts.push(
            await readFile(join(string(request.cwd), 'AGENTS.md'), 'utf8'),
          );
          return { text: 'Keep the candidate' };
        },
        async dispose() {},
      };
    },
  });
  const policy = {
    id: 'usage.policy',
    input_schema: { type: 'object' },
    output_schema: { type: 'object' },
    require: {
      observer: observationContract.id,
      proposer: 'contract.proposer',
      agent: agentContract.id,
    },
    defaults: {
      memory: false,
      bindings: {
        observer: { plugin: 'usage.observer', config: {} },
        proposer: {
          plugin: 'proposer.agent',
          config: {
            prompt: './propose.md',
            agentRef: 'agent',
          },
        },
        agent: { plugin: 'usage.agent', config: {} },
      },
    },
  };
  await writeFile(
    join(directory, 'policy.ts'),
    `import {definePolicy} from 'arsi/policy';
  export default definePolicy({...${JSON.stringify(policy)},state:{ready:false},async run(ctx){
   if(!ctx.state.ready)await ctx.session.run('observe',async()=>{
     for(let i=0;i<3;i++)await ctx.invoke('observer',{candidateRef:String(ctx.application.initialCandidate)});
     ctx.state.ready=true;
   });
   await ctx.invoke('proposer',{parent:String(ctx.application.initialCandidate),goal:'Propose a candidate',evidenceRefs:[]});
   return {};
  }})`,
  );
  registry.registerPolicy('usage.policy', directory);
  await writeFile(
    join(directory, 'reflection.yaml'),
    JSON.stringify({
      trigger: { on: 'session-completed', every: 1 },
      evidence: { includeBindings: ['observer'] },

      goal: './goal.md',
      implementation: {
        ref: 'reflection.agent',
        config: { agentRef: 'agent' },
      },
    }),
  );
  await writeFile(join(directory, 'goal.md'), 'Improve the Proposer prompt');
  const recipePath = join(directory, 'recipe.yaml');
  await writeFile(
    recipePath,
    JSON.stringify({
      schemaVersion: 'rsi.recipe/v1',
      policyExecution: { trust: 'strategy' },
      reflection: { configFile: './reflection.yaml' },
      id: 'usage.recipe',
      watchdog: false,
      application: { plugin: 'usage.application', config: {} },
      policy: { id: 'usage.policy', config: {}, input: {} },
      bindings: {},
      budget: { operations: 20, elapsedWallMs: 30000 },
    }),
  );
  const result = await manager.run(recipePath, { id: 'usage.experiment' });
  assert.equal(result.status, 'succeeded');
  assert.equal(
    (await manager.facts.list('evolution-runs'))[0]?.status,
    'submitted',
    JSON.stringify(await manager.facts.list('evolution-runs')),
  );
  assert.equal(generated, 1);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0]!, /Verify applicability first/);
  assert.equal(
    await readFile(join(directory, 'propose.md'), 'utf8'),
    'Propose carefully.',
  );
  const calls = await manager.facts.list('calls');
  const proposerCall = calls.find((call) => call.bindingId === 'proposer');
  assert.ok(proposerCall);
  assert.equal(
    proposerCall.policyRevisionRef,
    object(result.strategy).revision,
  );
  assert.notEqual(
    proposerCall.policyRevisionRef,
    calls.find((c) => c.bindingId === 'observer')?.policyRevisionRef,
  );
});
