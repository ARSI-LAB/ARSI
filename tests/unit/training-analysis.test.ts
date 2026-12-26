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
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  agentContract,
  type OperationDefinition,
  type JsonObject,
} from '../../src/contracts/index.js';
import { object, string } from '../../src/shared/json.js';
import { proposerDefinition } from '../../src/plugins/proposer-agent/index.js';
import { reflectionDefinition } from '../../src/plugins/reflection-agent/index.js';
import { portableRevision } from '../../src/runtime/evolution/portable.js';
import { wikiFixture } from '../helpers/adaptive-wikiskill.js';
import { judge, protocol } from '../helpers/official-evaluation.js';

function findStep(block: JsonObject, id: string): JsonObject {
  assert.ok(Array.isArray(block.steps));
  return object(block.steps.find((s) => object(s).id === id));
}

test('Reflection can deliver a finding to the pending proposal without creating a plugin or repeating it next round', async (t) => {
  const delivered: JsonObject[] = [];
  const grades: string[][] = [];
  let analysis: JsonObject | undefined;
  const agent: OperationDefinition = {
    id: 'wiki.agent',
    contract: agentContract,
    configSchema: { type: 'object' },
    async create() {
      return {
        async execute(raw, ctx) {
          const request = object(raw);
          const cwd = string(request.cwd);
          if (
            !JSON.stringify(request.tools ?? []).includes('policy_validate')
          ) {
            const meta = object(
              JSON.parse(
                await readFile(join(cwd, 'context/input.json'), 'utf8'),
              ),
            );
            delivered.push(object(meta.observations));
            return { text: 'No candidate change' };
          }
          if (analysis) return { text: 'Keep the strategy' };
          const summary = object(
            JSON.parse(
              await readFile(
                join(cwd, 'context/evolution/training-summary.json'),
                'utf8',
              ),
            ),
          );
          assert.ok(Array.isArray(summary.measurements));
          const ref = string(object(summary.measurements[0]).measurementRef);
          analysis = {
            evidenceRefs: [ref],
            previousAttempts: ['A reminder already exists'],
            recommendedDirections: ['Check ordering instead'],
          };
          const path = join(cwd, 'candidate/policy/flow.json');
          const flow = object(JSON.parse(await readFile(path, 'utf8')));
          const proposal = object(
            findStep(findStep(flow, 'search'), 'propose').with,
          );
          const invalidFindings: JsonObject[] = [
            { evidenceRefs: ['measurement-' + 'f'.repeat(64)] },
            { evidenceRefs: ['artifact:' + 'a'.repeat(64)] },
            { sourceCallId: 'call-' + '1'.repeat(32) },
            { expectedAnswers: ['hidden'] },
            { official: { score: 1, accepted: true } },
            { previousAttempts: ['甲'.repeat(3000)] },
          ];
          for (const override of invalidFindings) {
            proposal.observations = {
              trainingAnalysis: { ...analysis, ...override },
            };
            await writeFile(path, JSON.stringify(flow));
            const invalid = object(
              await ctx.callAgentTool('policy_validate', {}),
            );
            assert.equal(invalid.valid, false);
          }
          proposal.observations = {
            other: 'preserve',
            trainingAnalysis: analysis,
          };
          await writeFile(path, JSON.stringify(flow));
          const valid = object(await ctx.callAgentTool('policy_validate', {}));
          assert.equal(valid.valid, true, JSON.stringify(valid));
          return { text: 'Private rationale outside the structured finding' };
        },
        async dispose() {},
      };
    },
  };
  const f = await wikiFixture({
    edit: true,
    agent,
    reflection: reflectionDefinition,
    plugins: [proposerDefinition, judge(grades)],
    patch: {
      reflection: { configFile: './reflection.yaml' },
      policy: {
        id: 'policy.wikiskill',
        config: {
          maxRounds: 2,
          dataset: {
            trainTaskIds: ['t1'],
            validationTaskIds: ['v1', 'v2'],
            testTaskIds: ['h1'],
          },
        },
      },
      evaluationProtocol: protocol(),
    },
  });
  t.after(f.dispose);
  await writeFile(
    join(f.manager.rootDirectory, 'reflection.yaml'),
    JSON.stringify({
      implementation: { config: { agentRef: 'agent' } },
      trigger: { on: 'before-step', step: 'propose', every: 1 },
      targets: { policy: true, state: true },
      evidence: { view: 'training-summary', includeBindings: ['evaluator'] },
    }),
  );
  await f.run();
  assert.ok(analysis);
  assert.deepEqual(delivered, [
    { other: 'preserve', trainingAnalysis: analysis },
    { other: 'preserve' },
  ]);
  const proposals = (await f.manager.facts.list('calls')).filter(
    (c) => c.bindingId === 'proposer',
  );
  assert.equal(proposals.length, 2);
  assert.equal(
    proposals.filter(
      (c) => object(object(c.input).observations).trainingAnalysis,
    ).length,
    1,
  );
  assert.deepEqual(grades, [['v1', 'v2'], ['h1']]);
  const active = proposals.find(
    (c) => object(object(c.input).observations).trainingAnalysis,
  )!;
  const exported = await portableRevision(
    f.manager.facts,
    f.manager.artifactsFor,
    string(active.policyRevisionRef),
  );
  const proposal = findStep(
    findStep(object(exported.body), 'search'),
    'propose',
  );
  assert.deepEqual(object(proposal.with).observations, { other: 'preserve' });
  assert.doesNotMatch(
    JSON.stringify(exported),
    /Check ordering instead|measurement-[0-9a-f]{64}/,
  );
});
