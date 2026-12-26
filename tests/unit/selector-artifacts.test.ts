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
import { string } from '../../src/shared/json.js';
import {
  managerFixture,
  measurementFixture,
} from '../helpers/manager-fixture.js';

test('an invalid anonymous label is rejected immediately, and four missing selections fail the call', async (t) => {
  let rounds = 0;
  const agent: OperationDefinition = {
    id: 'test.out-of-range',
    contract: agentContract,
    configSchema: {},
    create: async () => ({
      async execute(_input, ctx) {
        rounds++;
        await assert.rejects(ctx.callAgentTool('select', { label: 100 }));
        return {
          text: JSON.stringify({
            selectedIndex: 0,
            reason: 'The first candidate seems best.',
          }),
        };
      },
      async dispose() {},
    }),
  };
  const f = await managerFixture(
    async (ctx): Promise<JsonObject> => {
      const candidateRef = string(
        (await ctx.applicationMetadata()).initialCandidateRef,
      );
      const measurementRef = await ctx.recordMeasurement(
        await measurementFixture(ctx),
      );
      await assert.rejects(
        ctx.invoke('selector', {
          candidates: [{ candidateRef, measurementRef }],
          rubric: 'Quality',
        }),
        /select/i,
      );
      return {};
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
    },
  );
  t.after(f.dispose);
  await writeFile(
    join(f.manager.rootDirectory, 'selector.md'),
    'Compare the deliveries.',
  );
  assert.equal((await f.run()).status, 'succeeded');
  assert.equal(rounds, 4);
  const calls = (await f.manager.facts.list('calls')).filter(
    (call) => call.bindingId === 'selector',
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.status, 'failed');
  assert.equal(calls[0]?.output, undefined);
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
        return {
          text: 'Best delivery',
          toolCalls: [{ name: 'select', input: { label: 0 } }],
        };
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
