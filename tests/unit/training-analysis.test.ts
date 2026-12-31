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
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { parse, stringify } from 'yaml';
import {
  verifierContract,
  proposerContract,
  type OperationDefinition,
  type JsonObject,
} from '../../src/contracts/index.js';
import { collectEvolutionEvidence } from '../../src/runtime/evolution/evidence.js';
import { object, string, strings } from '../../src/shared/json.js';
import { judge, protocol } from '../helpers/official-evaluation.js';
import { managerFixture } from '../helpers/manager-fixture.js';

test('a Strategy delivers a verified training finding only with the exact evidence of this proposal', async (t) => {
  const delivered: JsonObject[] = [];
  const verifier: OperationDefinition = {
    id: 'verifier.harness',
    contract: verifierContract,
    configSchema: true,
    async create() {
      return {
        async execute(value, ctx) {
          const refs = strings(object(object(value).subject).measurementRefs);
          await ctx.readEvidence(refs, { view: 'training' });
          return {
            reportRef: await ctx.artifacts.putJson({ ok: true }),
            trainingAnalysis: {
              sourceCallId: ctx.callId,
              evidenceRefs: refs,
              failureClusters: ['order mismatch'],
            },
          };
        },
        async dispose() {},
      };
    },
  };
  const proposer: OperationDefinition = {
    id: 'test.proposer',
    contract: proposerContract,
    configSchema: true,
    async create() {
      return {
        async execute(value) {
          const input = object(value);
          delivered.push(object(input.observations));
          return {
            status: 'no-change',
            candidateRef: input.parent!,
            diffRef: null,
            rationale: 'unchanged',
          };
        },
        async dispose() {},
      };
    },
  };
  const f = await managerFixture(async () => ({}), {
    plugins: [judge([]), verifier, proposer],
    bindings: {
      evaluator: { plugin: 'reference.judge', config: {} },
      analyze: { plugin: verifier.id, config: {} },
      proposer: { plugin: proposer.id, config: {} },
    },
    policy: {
      body: `
      const parent=ctx.application.initialCandidate;
      const {measurementRef}=await ctx.invoke('evaluator',{candidateRef:parent,taskIds:['t1']});
      const evidenceRefs=[measurementRef];
      const goal='Improve ordering';
      const {trainingAnalysis}=await ctx.invoke('analyze',{subject:{candidateRef:parent,measurementRefs:evidenceRefs},goal});
      await ctx.invoke('proposer',{parent,goal,evidenceRefs,observations:{other:'preserve',trainingAnalysis}});
      await ctx.invoke('proposer',{parent,goal,evidenceRefs,observations:{other:'preserve'}});
      return {candidateRef:parent};`,
    },
  });
  t.after(f.dispose);
  const path = join(f.manager.rootDirectory, 'recipe.yaml');
  const recipe = parse(await readFile(path, 'utf8'));
  recipe.evaluationProtocol = protocol();
  await writeFile(path, stringify(recipe));
  const result = await f.run();
  assert.equal(result.status, 'succeeded');
  assert.equal(delivered.length, 2);
  assert.deepEqual(object(delivered[0]!.trainingAnalysis).failureClusters, [
    'order mismatch',
  ]);
  assert.deepEqual(delivered[1], { other: 'preserve' });
});

test('a local analyzer must actually read its cited training measurements before a proposal can use its result', async (t) => {
  for (const reads of [true, false]) {
    let accepted = 0;
    const proposer: OperationDefinition = {
      id: 'test.proposer',
      contract: proposerContract,
      configSchema: true,
      async create() {
        return {
          async execute(value) {
            accepted++;
            return {
              status: 'no-change',
              candidateRef: object(value).parent!,
              diffRef: null,
              rationale: 'unchanged',
            };
          },
          async dispose() {},
        };
      },
    };
    const f = await managerFixture(async () => ({}), {
      plugins: [judge([]), proposer],
      bindings: {
        evaluator: { plugin: 'reference.judge', config: {} },
        proposer: { plugin: proposer.id, config: {} },
      },
      policy: {
        body: `
        const parent=ctx.application.initialCandidate;
        await ctx.step('proposal', async ()=>{
          const {measurementRef}=await ctx.step('evaluate_parent',()=>ctx.invoke('evaluator',{candidateRef:parent,taskIds:['t1']}));
          const evidenceRefs=[measurementRef];
          const {trainingAnalysis}=await ctx.invoke('analyze',{measurementRef});
          await ctx.step('propose',()=>ctx.invoke('proposer',{parent,goal:'Improve ordering',evidenceRefs,observations:{trainingAnalysis}}));
        });
        return {candidateRef:parent};`,
      },
    });
    t.after(f.dispose);
    const root = f.manager.rootDirectory;
    await writeFile(
      join(root, 'bindings.ts'),
      `
      import {definePlugin} from 'arsi/policy';
      export default {analyze:definePlugin({
        async execute({measurementRef},ctx){
          if(${reads}&&!await ctx.facts.get('measurements',measurementRef))throw new Error('Training measurement unavailable');
          return {trainingAnalysis:{sourceCallId:ctx.callId,evidenceRefs:[measurementRef],failureClusters:['order mismatch']}};
        }
      })};
    `,
    );
    const path = join(root, 'recipe.yaml');
    const recipe = parse(await readFile(path, 'utf8'));
    recipe.evaluationProtocol = protocol();
    await writeFile(path, stringify(recipe));
    if (reads) {
      const preset = parse(
        await readFile(
          new URL('../../src/policies/gepa/reflection.yaml', import.meta.url),
          'utf8',
        ),
      ).evidence.includeSteps;
      assert.equal((await f.run()).status, 'succeeded');
      const snapshot = await f.manager.withSavedExperiment(
        'test',
        undefined,
        async ({ context, recipe }) => {
          const evidence = await collectEvolutionEvidence({
            context,
            kind: 'reflection',
            identity: 'inspect-analyzer',
            capturedAt: new Date().toISOString(),
            window: 'cumulative',
            observe: { steps: preset },
            dataset: recipe.evidenceDataset,
          });
          return context.facts.read('evidence-views', string(evidence.ref));
        },
      );
      const calls = object(snapshot.index).calls;
      assert.ok(Array.isArray(calls));
      const rows = calls.map((row) => object(row));
      const source = rows.find((row) => row.bindingId === 'analyze');
      const proposal = rows.find((row) => row.bindingId === 'proposer');
      assert.ok(source && proposal);
      assert.equal(proposal.analysisSource, source.callId);
      assert.deepEqual(source.deliveredTo, [proposal.callId]);
      assert.deepEqual(source.trainingReads, proposal.trainingInputs);
      assert.match(JSON.stringify(snapshot.files), /order mismatch/);
    } else await assert.rejects(f.run(), /unverified trainingAnalysis/);
    assert.equal(accepted, reads ? 1 : 0);
  }
});
