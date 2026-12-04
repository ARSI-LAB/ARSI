import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  agentContract,
  RuntimeContext,
  type JsonObject,
  type OperationDefinition,
} from '../../src/contracts/index.js';
import {
  FileArtifacts,
  FileFacts,
  FileWorkspaces,
} from '../../src/runtime/storage/index.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { artifactSelectorDefinition } from '../../src/plugins/selector-artifacts/index.js';
import { object, string } from '../../src/shared/json.js';
import {
  managerFixture,
  measurementFixture,
} from '../helpers/manager-fixture.js';

test('four invalid anonymous comparisons retain the first supplied candidate and its measurement', async (t) => {
  const pairs: { candidateRef: string; measurementRef: string }[] = [];
  const agent: OperationDefinition = {
    id: 'test.out-of-range',
    contract: agentContract,
    configSchema: {},
    create: async () => ({
      execute: async () => ({ selectedIndex: 100, reason: 'Invalid choice' }),
      async dispose() {},
    }),
  };
  const f = await managerFixture(
    async (ctx): Promise<JsonObject> => {
      if (pairs.length < 2) {
        const parent = string(
          (await ctx.applicationMetadata()).initialCandidateRef,
        );
        const candidateRef =
          pairs.length === 0
            ? parent
            : await ctx.recordCandidate(
                await ctx.artifacts.putJson({ kind: 'file-tree', files: [] }),
                parent,
              );
        const measurement = {
          ...(await measurementFixture(ctx)),
          candidateRef,
        };
        pairs.push({
          candidateRef,
          measurementRef: await ctx.recordMeasurement(measurement),
        });
        return {};
      }
      const output = object(
        await ctx.invoke('selector', { candidates: pairs, rubric: 'Quality' }),
      );
      const decision = object(
        await ctx.artifacts.readJson(string(output.decisionRef)),
      );
      assert.equal(output.candidateRef, pairs[0]?.candidateRef);
      assert.equal(output.measurementRef, pairs[0]?.measurementRef);
      assert.equal(decision.selectionMethod, 'first-candidate-fallback');
      assert.ok(Array.isArray(decision.candidates));
      assert.equal(
        object(decision.candidates[Number(decision.selectedIndex)])
          .originalIndex,
        0,
      );
      assert.match(string(decision.reason), /comparison was unavailable/);
      return { completed: true };
    },
    {
      plugins: [agent, artifactSelectorDefinition],
      bindings: {
        agent: { plugin: agent.id, config: {} },
        selector: {
          plugin: artifactSelectorDefinition.id,
          config: { agentRef: 'agent', prompt: './selector.md' },
        },
      },
      policy: {
        steps: ['first', 'second', 'select'].map((id) => ({
          id,
          type: 'invoke',
          use: 'driver',
        })),
        output: '${{ steps.select.output }}',
      },
    },
  );
  t.after(f.dispose);
  await writeFile(
    join(f.manager.rootDirectory, 'selector.md'),
    'Compare the deliveries.',
  );
  const result = await f.run();
  assert.equal(result.status, 'succeeded');
  assert.deepEqual(result.output, { completed: true });
  assert.equal(
    (await f.manager.facts.list('calls')).filter(
      (c) => c.bindingId === 'agent' && c.status === 'failed',
    ).length,
    4,
  );
});

test('registered artifact selector explicitly requests delivery evidence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-artifact-selector-'));
  const registry = new Registry();
  try {
    const prompt = join(root, 'prompt.md');
    const introduction = 'Choose the best delivery.'.repeat(6000);
    await writeFile(prompt, introduction + 'Prefer clear delivery.');
    const artifacts = new FileArtifacts(join(root, 'artifacts'));
    const unused = async (): Promise<never> => {
      throw new Error('Unexpected service');
    };
    let reads = 0;
    const prompts: string[] = [];
    const services: RuntimeContext = new RuntimeContext().extend({
      rootDirectory: root,
      dataDirectory: root,
      artifacts,
      facts: new FileFacts(join(root, 'facts')),
      workspaces: new FileWorkspaces(join(root, 'workspaces'), artifacts),
      readCandidate: unused,
      recordCandidate: unused,
      recordMeasurement: unused,
      readMeasurement: unused,
      application: unused,
      applicationMetadata: unused,
      invoke: unused,
      withInstance: unused,
      charge: unused,
      readEvidence: async (refs, options) => {
        assert.deepEqual(refs, ['measurement']);
        assert.deepEqual(options, { view: 'delivery' });
        reads++;
        return { delivery: 'public result' };
      },
      invokeAgent: async (_binding, request) => {
        const cwd = string(request.cwd);
        assert.match(
          await readFile(join(cwd, 'AGENTS.md'), 'utf8'),
          /Read context\/instructions\.md/,
        );
        const instructions = await readFile(
          join(cwd, 'context/instructions.md'),
          'utf8',
        );
        assert.ok(Buffer.byteLength(instructions) > 120000);
        prompts.push(instructions);
        assert.deepEqual(
          JSON.parse(
            await readFile(join(cwd, 'context/candidates.json'), 'utf8'),
          ),
          [{ label: 0, delivery: { delivery: 'public result' } }],
        );
        return { selectedIndex: 0, reason: 'Best delivery' };
      },
    });
    const context: RuntimeContext = new RuntimeContext().extend({
      experimentId: 'exp',
      callId: 'call',
      bindingId: 'selector',
      idempotencyKey: 'call',
      directory: root,
      signal: new AbortController().signal,
      cleanup: new AbortController().signal,
    });
    registry.registerOperation(artifactSelectorDefinition);
    const operation = await registry
      .get(artifactSelectorDefinition.id)
      .create({ prompt }, services);
    try {
      const result = await operation.execute(
        {
          candidates: [
            { candidateRef: 'candidate', measurementRef: 'measurement' },
          ],
          rubric: 'Quality',
        },
        context.extend(services),
      );
      assert.equal(reads, 1);
      assert.ok(prompts[0]?.includes('Prefer clear delivery.'));
      await writeFile(prompt, introduction + 'Prefer complete delivery.');
      await operation.execute(
        {
          candidates: [
            { candidateRef: 'candidate', measurementRef: 'measurement' },
          ],
          rubric: 'Quality',
        },
        context.extend(services),
      );
      assert.ok(prompts[1]?.includes('Prefer complete delivery.'));
      assert.equal(prompts[1]?.includes('Prefer clear delivery.'), false);
      assert.equal(
        await readFile(prompt, 'utf8'),
        introduction + 'Prefer complete delivery.',
      );
      assert.equal(
        result &&
          typeof result === 'object' &&
          !Array.isArray(result) &&
          result.candidateRef,
        'candidate',
      );
    } finally {
      await operation.dispose();
    }
  } finally {
    await registry.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
