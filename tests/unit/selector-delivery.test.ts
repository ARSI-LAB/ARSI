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
import test from 'node:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  agentContract,
  type JsonObject,
  type OperationDefinition,
} from '../../src/contracts/index.js';
import { artifactSelectorDefinition } from '../../src/plugins/selector-artifacts/index.js';
import { object, string } from '../../src/shared/json.js';
import {
  managerFixture,
  measurementFixture,
} from '../helpers/manager-fixture.js';

test('Policy receives the original selection after separate label and reason supplements', async (t) => {
  let rounds = 0;
  const backend: OperationDefinition = {
    id: 'test.selector-backend',
    contract: agentContract,
    configSchema: {},
    async create() {
      return {
        async execute(request, context) {
          if (++rounds === 1)
            return { text: 'I have compared the candidates.' };
          const message = string(object(request).message);
          if (rounds === 2) {
            assert.match(message, /Call select/i);
            await assert.rejects(context.callAgentTool('select', { label: 9 }));
            await context.callAgentTool('select', { label: 2 });
            return { text: ' \n ' };
          }
          assert.match(message, /explain/i);
          assert.doesNotMatch(message, /Call select/i);
          await assert.rejects(
            context.callAgentTool('select', { label: 1 }),
            /already been selected/,
          );
          return { text: 'The delivery best meets the rubric.' };
        },
        async dispose() {},
      };
    },
  };
  const fixture = await managerFixture(
    async (ctx) => {
      const candidates: JsonObject[] = [];
      for (let i = 0; i < 3; i++) {
        const candidateRef = await ctx.recordCandidate(
          await ctx.artifacts.putJson({
            kind: 'file-tree',
            files: [
              {
                path: 'variant.txt',
                mode: 420,
                base64: Buffer.from(String(i)).toString('base64'),
              },
            ],
          }),
          null,
        );
        const measurement = await measurementFixture(ctx);
        const measurementRef = await ctx.recordMeasurement({
          ...measurement,
          candidateRef,
          finishedAt: new Date(Date.UTC(2026, 9, 26, 0, 0, 1, i)).toISOString(),
        });
        candidates.push({ candidateRef, measurementRef });
      }
      return ctx.invoke('selector', {
        candidates,
        rubric: 'Compare delivery.',
      });
    },
    {
      plugins: [backend, artifactSelectorDefinition],
      bindings: {
        agent: { plugin: backend.id, config: {} },
        selector: {
          plugin: artifactSelectorDefinition.id,
          config: { prompt: './selector.md', agentRef: 'agent' },
        },
      },
    },
  );
  t.after(fixture.dispose);
  await writeFile(
    join(fixture.manager.rootDirectory, 'selector.md'),
    'Compare the anonymous deliveries.',
  );
  const experiment = await fixture.run();
  assert.equal(experiment.status, 'succeeded');
  assert.equal(rounds, 3);
  const output = object(experiment.output);
  const decision = object(
    await fixture.manager
      .artifactsFor('test')
      .readJson(string(output.decisionRef)),
  );
  assert.equal(decision.selectedIndex, 2);
  assert.ok(Array.isArray(decision.candidates));
  const selected = object(decision.candidates[2]);
  assert.equal(output.candidateRef, selected.candidateRef);
  assert.equal(output.measurementRef, selected.measurementRef);
  assert.equal(decision.reason, 'The delivery best meets the rubric.');
});
