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
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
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
            const grants = object(
              object(metadata.editConstraints).evolutionPermissions,
            );
            assert.equal(grants.plugins, null);
            assert.equal(grants.policy, false);
            assert.equal(grants.state, false);
            assert.ok(Array.isArray(grants.resources));
            assert.deepEqual(
              grants.resources.map((r) => object(r).path),
              ['resources/proposer/prompt'],
            );
            assert.ok(!JSON.stringify(grants).includes(directory));
            assert.equal(request.maxModelCalls, undefined);
            assert.equal(context.scope?.limits.elapsedWallMs, undefined);
            assert.ok(
              (
                await readFile(join(string(request.cwd), 'AGENTS.md'), 'utf8')
              ).trim(),
            );
            assert.ok(Array.isArray(request.tools));
            assert.deepEqual(
              request.tools.map((tool) => object(tool).name).sort(),
              ['policy_diff', 'policy_inspect', 'policy_validate'],
            );
            await writeFile(
              join(string(request.cwd), 'candidate/resources/proposer/prompt'),
              'Verify applicability first.',
            );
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
    schemaVersion: 'rsi.policy/v1',
    id: 'usage.policy',
    input_schema: { type: 'object' },
    output_schema: { type: 'object' },
    require: {
      observer: { contract: observationContract.id },
      proposer: { contract: 'contract.proposer' },
      agent: { contract: agentContract.id },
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
    output: {},
    steps: [
      ...[1, 2, 3].map((i) => ({
        id: `observe_${i}`,
        type: 'invoke',
        use: 'observer',
        with: { candidateRef: '${{ application.initialCandidate }}' },
      })),
      {
        id: 'propose',
        type: 'invoke',
        use: 'proposer',
        with: {
          parent: '${{ application.initialCandidate }}',
          goal: 'Propose a candidate',
          evidenceRefs: [],
        },
      },
    ],
  };
  await writeFile(join(directory, 'policy.yaml'), JSON.stringify(policy));
  registry.registerPolicy('usage.policy', join(directory, 'policy.yaml'));
  await writeFile(
    join(directory, 'reflection.yaml'),
    JSON.stringify({
      trigger: { on: 'after-step', step: 'observe_3', every: 1 },
      evidence: { includeBindings: ['observer'] },
      targets: { include: { proposer: ['prompt'] } },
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
    'activated',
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
  const revisions = object(object(result.evolution).revisionRefs);
  assert.equal(proposerCall.revisionRef, revisions.proposer);
});
test('real Proposer calls without Measurements expose linked versions, actual Agent requests, traces and candidate patches', async (t) => {
  const directory = await mkdtemp(
    join(tmpdir(), 'rsi-reflection-proposer-evidence-'),
  );
  const runtime = await createRuntime({ rootDirectory: directory });
  t.after(async () => {
    await runtime.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  const { registry, manager } = runtime;
  await writeFile(
    join(directory, 'proposer.md'),
    'Use the current evidence to propose a concrete edit.',
  );
  await writeFile(join(directory, 'goal.md'), 'Inspect proposer changes');
  registry.registerOperation({
    id: 'comparison.application',
    configSchema: { type: 'object' },
    contract: applicationContract,
    async create(): Promise<Operation<ApplicationInput, ApplicationOutput>> {
      return {
        async execute(input, context) {
          if (input.action === 'initialize') {
            const ref = await context.artifacts.putJson({
              kind: 'file-tree',
              files: [
                {
                  path: 'asset.md',
                  mode: 0o644,
                  base64: Buffer.from('baseline').toString('base64'),
                },
              ],
            });
            return {
              action: 'initialize',
              target: {},
              capabilities: [],
              initialCandidateRef: await context.recordCandidate(ref, null),
            };
          }
          if (input.action === 'validate') {
            return { action: 'validate' };
          }
          if (input.action === 'commit') {
            const workspace = await context.workspaces.read(input.editRef);
            const ref = await context.artifacts.capture(workspace.directory);
            return {
              action: 'commit',
              status: 'created',
              candidateRef: await context.recordCandidate(
                ref,
                input.parentCandidateRef,
              ),
              diffRef: await context.artifacts.putJson({
                text: `actual candidate patch: ${await readFile(join(workspace.directory, 'asset.md'), 'utf8')}`,
              }),
            };
          }
          throw Error('Unexpected Application action');
        },
        async dispose() {},
      };
    },
  });
  let proposals = 0,
    reflections = 0;
  const reflectionCalls: string[] = [];
  registry.registerOperation({
    id: 'comparison.agent',
    contract: agentContract,
    configSchema: { type: 'object' },
    create: async () => ({
      execute: async (raw, context): Promise<JsonObject> => {
        const request = object(raw);
        if (string(request.message).includes('Inspect proposer changes')) {
          reflections++;
          reflectionCalls.push(context.callId);
          assert.ok(Array.isArray(request.tools));
          assert.deepEqual(
            request.tools.map((tool) => object(tool).name).sort(),
            ['policy_diff', 'policy_inspect', 'policy_validate'],
          );
          if (reflections === 1)
            await writeFile(
              join(string(request.cwd), 'candidate/resources/proposer/prompt'),
              'Inspect source asset before editing.',
            );
          return { text: 'Controlled resource comparison' };
        }
        proposals++;
        if (proposals === 2)
          assert.match(
            await readFile(join(string(request.cwd), 'AGENTS.md'), 'utf8'),
            /Inspect source asset before editing/,
          );
        context.event.emit('rsi/agent-observation', {
          runId: 'main',
          event: {
            type: 'tool.completed',
            toolCallId: 'source-read',
            name: 'read_file',
            status: 'succeeded',
            output: {
              path: 'asset.md',
              result: await readFile(
                join(string(request.cwd), 'candidate', 'asset.md'),
                'utf8',
              ),
              observation: 'actual captured source read',
            },
          },
        });
        await writeFile(
          join(string(request.cwd), 'candidate/asset.md'),
          `candidate revision ${proposals}`,
        );
        return { text: `proposed revision ${proposals}` };
      },
      dispose: async () => {},
    }),
  });
  await writeFile(
    join(directory, 'reflection.yaml'),
    JSON.stringify({
      trigger: { on: 'loop', every: 1 },
      evidence: { includeBindings: ['proposer'] },
      targets: { include: { proposer: ['prompt'] } },
      goal: './goal.md',
      implementation: {
        ref: 'reflection.agent',
        config: { agentRef: 'agent' },
      },
    }),
  );
  const call = (id: string, parent: string) => ({
    type: 'invoke',
    id,
    use: 'proposer',
    with: { parent, goal: 'Create the next candidate', evidenceRefs: [] },
  });
  await writeFile(
    join(directory, 'policy.yaml'),
    JSON.stringify({
      schemaVersion: 'rsi.policy/v1',
      id: 'comparison.policy',
      input_schema: { type: 'object' },
      output_schema: { type: 'object' },
      require: {
        proposer: { contract: 'contract.proposer' },
        agent: { contract: agentContract.id },
      },
      defaults: {
        memory: false,
        bindings: {
          proposer: {
            plugin: 'proposer.agent',
            config: {
              prompt: './proposer.md',
              agentRef: 'agent',
            },
          },
          agent: { plugin: 'comparison.agent', config: {} },
        },
      },
      output: {},
      steps: [
        {
          id: 'round',
          type: 'loop',
          maxIterations: 2,
          steps: [call('propose', '${{ application.initialCandidate }}')],
        },
      ],
    }),
  );
  registry.registerPolicy('comparison.policy', join(directory, 'policy.yaml'));
  await writeFile(
    join(directory, 'recipe.yaml'),
    JSON.stringify({
      schemaVersion: 'rsi.recipe/v1',
      reflection: { configFile: './reflection.yaml' },
      id: 'comparison',
      watchdog: false,
      application: { plugin: 'comparison.application', config: {} },
      policy: { id: 'comparison.policy', config: {}, input: {} },
      budget: { operations: 100, elapsedWallMs: 30000 },
    }),
  );
  const result = await manager.run(join(directory, 'recipe.yaml'), {
    id: 'comparison',
  });
  assert.equal(result.status, 'succeeded');
  assert.ok(
    (await manager.facts.list('evolution-runs')).some(
      (run) => run.status === 'no-change',
    ),
  );
  assert.equal(reflections, 2);
  assert.deepEqual(await manager.facts.list('measurements'), []);
  const receipt = await manager.facts.read('calls', reflectionCalls[1]!);
  const cwd = string(object(receipt.input).cwd);
  const entries = await readdir(cwd, { recursive: true, withFileTypes: true });
  const files = entries.filter(
    (entry) => entry.isFile() && entry.parentPath !== cwd,
  );
  const body = (
    await Promise.all(
      files.map((file) => readFile(join(file.parentPath, file.name), 'utf8')),
    )
  ).join('\n');
  assert.match(body, /actual candidate patch: candidate revision 2/);
  assert.match(body, /actual captured source read/);
  assert.match(body, /Use the current evidence to propose a concrete edit/);
  assert.match(body, /retrospective-comparison/);
  assert.match(body, /Inspect source asset before editing/);
  assert.ok(files.some((file) => file.name.endsWith('-difference.patch')));
  const calls = (await manager.facts.list('calls')).filter(
    (record) => record.bindingId === 'proposer',
  );
  assert.equal(calls.length, 2);
  assert.equal(
    calls.filter((record) => typeof record.revisionRef === 'string').length,
    1,
  );
});
