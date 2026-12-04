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

test('Policy receives the selected candidate after a supplement with a free-text final reply', async (t) => {
  let rounds = 0;
  const backend: OperationDefinition = {
    id: 'test.selector-backend',
    contract: agentContract,
    configSchema: {},
    async create() {
      return {
        async execute(request, context) {
          await context.charge('modelCalls', 1);
          if (++rounds === 1)
            return { text: 'I have compared the candidates.' };
          assert.match(string(object(request).message), /select/i);
          await assert.rejects(context.callAgentTool('select', { label: 9 }));
          await context.callAgentTool('select', { label: 2 });
          return { text: 'Finished.' };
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
  assert.equal(rounds, 2);
  const output = object(experiment.output);
  const decision = object(
    await fixture.manager.artifacts.readJson(string(output.decisionRef)),
  );
  assert.equal(decision.selectedIndex, 2);
  assert.ok(Array.isArray(decision.candidates));
  const selected = object(decision.candidates[2]);
  assert.equal(output.candidateRef, selected.candidateRef);
  assert.equal(output.measurementRef, selected.measurementRef);
  assert.equal(decision.reason, 'Finished.');
});
