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
import { mkdtemp, realpath, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  applicationContract,
  type ApplicationInput,
  type ApplicationOutput,
  type Operation,
  defineContract,
  reflectionContract,
  type JsonObject,
  type OperationDefinition,
} from '../../src/contracts/index.js';
import { Manager } from '../../src/runtime/manager/index.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { object, string } from '../../src/shared/json.js';
import { measurementFixture } from '../helpers/manager-fixture.js';

test('Reflection preserves root overrides and resumes from locked definitions without repeating completed steps', async (t) => {
  const root = await mkdtemp(
    join(await realpath(tmpdir()), 'rsi-reflection-scopes-'),
  );
  const registry = new Registry();
  const manager = new Manager({ registry, rootDirectory: root });
  t.after(async () => {
    await manager.dispose();
    await registry.dispose();
    await rm(root, { recursive: true, force: true });
  });
  let generatorInterruption: AbortController | undefined;
  let initializations = 0;
  let interruption: AbortController | undefined;
  const generations: { binding: string; goal: string }[] = [];
  registry.registerOperation({
    id: 'scoped.application',
    configSchema: { type: 'object' },
    contract: applicationContract,
    async create(
      _config,
      services,
    ): Promise<Operation<ApplicationInput, ApplicationOutput>> {
      services.event.on('rsi/policy-step-completed', (event) => {
        if (
          event.policyScopeId === 'root' &&
          event.stepPath === 'steps/finish' &&
          interruption
        ) {
          const controller = interruption;
          interruption = undefined;
          controller.abort(
            new Error('interrupt after Reflection step checkpoint'),
          );
        }
      });
      return {
        async execute(input, context) {
          if (input.action === 'initialize') {
            initializations++;
            return initializeEmptyApplication(input, context);
          }
          throw Error('Unexpected Application action');
        },
        async dispose() {},
      };
    },
  });
  const worker: OperationDefinition = {
    id: 'scoped.worker',
    contract: defineContract({
      id: 'contract.scoped-worker',
      input_schema: { type: 'object' },
      output_schema: { type: 'object' },
    }),
    configSchema: {
      type: 'object',
      properties: { prompt: { type: 'string', 'x-rsi-path': 'file' } },
      required: ['prompt'],
      additionalProperties: false,
    },
    async create() {
      return {
        async execute(_input, context) {
          const measurement = await measurementFixture(context);
          measurement.candidateRef = await context.artifacts.putJson({
            candidate: context.callId,
          });
          measurement.evaluator = {
            pluginId: 'scoped.worker',
            implementationDigest: 'test',
          };
          return {
            measurementRef: await context.recordMeasurement(measurement),
          };
        },
        async dispose() {},
      };
    },
  };
  registry.registerOperation(worker);
  registry.registerOperation({
    id: 'scoped.generator',
    contract: reflectionContract,
    configSchema: {
      type: 'object',
      properties: { apiKey: { type: 'string' } },
      additionalProperties: false,
    },
    async create() {
      return {
        async execute(input, context) {
          assert.equal(context.scope?.limits.evidenceBytes, 4096);
          generations.push({
            binding: context.bindingId,
            goal: string(object(input).goal),
          });
          if (generatorInterruption) {
            const error = new Error('interrupt Reflection generator');
            generatorInterruption.abort(error);
            generatorInterruption = undefined;
            throw error;
          }
          return {
            status: 'no-change',
            proposal: null,
            reason: 'No model required',
          };
        },
        async dispose() {},
      };
    },
  });
  const workSteps = [0, 1, 2].map((index) => ({
    id: `work${index}`,
    type: 'invoke',
    use: 'worker',
  }));
  const apiKey = 'fixture-reflection-credential';
  const config = (goal: string): JsonObject => ({
    trigger: { on: 'after-step', step: 'work2', every: 1 },
    evidence: { includeBindings: ['worker'] },
    targets: { include: { worker: ['prompt'] } },
    goal,
    implementation: { ref: 'scoped.generator', config: { apiKey } },
    budget: { evidenceBytes: 4096 },
  });
  await writeFile(join(root, 'prompt.md'), 'current guidance');
  await writeFile(join(root, 'override-goal.md'), 'root override goal');
  await writeFile(join(root, 'changed-goal.md'), 'changed root goal');

  const policy: JsonObject = {
    schemaVersion: 'rsi.policy/v1',
    id: 'scoped.root',
    input_schema: { type: 'object' },
    output_schema: { type: 'object' },
    require: { worker: { contract: worker.contract.id } },
    defaults: {
      memory: false,
      reflection: { configFile: './missing-default.yaml' },
      bindings: {
        worker: { plugin: worker.id, config: { prompt: './prompt.md' } },
      },
    },
    steps: [...workSteps, { id: 'finish', type: 'state', state: {} }],
    output: {},
  };
  const policyPath = join(root, 'policy.yaml');
  await writeFile(policyPath, JSON.stringify(policy));
  registry.registerPolicy('scoped.root', policyPath);
  const recipePath = join(root, 'recipe.yaml');
  const recipe: JsonObject = {
    schemaVersion: 'rsi.recipe/v1',
    watchdog: false,
    id: 'scoped',
    application: { plugin: 'scoped.application', config: {} },
    policy: { id: 'scoped.root', input: {}, config: {} },
    reflection: { configFile: './reflection.yaml' },
    budget: { operations: 100, elapsedWallMs: 30000, cleanupReserveMs: 1000 },
  };
  await writeFile(
    join(root, 'reflection.yaml'),
    JSON.stringify(config('./override-goal.md')),
  );
  await writeFile(recipePath, JSON.stringify(recipe));
  interruption = new AbortController();
  const logMessages: string[] = [];
  const onLogRedactor = (redact: (message: string) => string): void => {
    logMessages.push(redact('generator used ' + apiKey));
  };
  await assert.rejects(
    manager.run(recipePath, {
      id: 'scoped',
      signal: interruption.signal,
      onLogRedactor,
    }),
    /interrupt after Reflection/,
  );
  assert.equal(initializations, 1);
  assert.deepEqual(generations, [
    { binding: '_reflection', goal: 'root override goal' },
  ]);
  const partial = (await manager.facts.list('evolution-runs')).filter(
    (fact) => fact.experimentId === 'scoped',
  );
  assert.equal(partial.length, 1);
  assert.equal(partial[0]!.policyScopeId, 'root');
  const definition = await manager.facts.read('definitions', 'scoped');
  assert.equal(object(definition.reflection).evidenceView, 'training');
  const preparedRef = string(partial[0]!.evidenceViewRef);
  const prepared = await manager.facts.read('evidence-views', preparedRef);
  assert.equal(prepared.evidenceView, 'training');
  const resumeOptions = { id: 'scoped', resume: true, onLogRedactor };
  const resumed = await manager.run(recipePath, resumeOptions);
  assert.equal(resumed.status, 'succeeded');
  await manager.run(recipePath, resumeOptions);
  assert.deepEqual(logMessages, Array(3).fill('generator used [redacted]'));
  assert.equal(initializations, 1);
  assert.equal(generations.length, 1);
  const completed = (await manager.facts.list('evolution-runs')).filter(
    (fact) => fact.experimentId === 'scoped',
  );
  assert.equal(completed.length, 1);
  assert.equal(completed[0]!.evidenceViewRef, preparedRef);
  const initialRevision = (await manager.facts.list('revisions')).find(
    (record) => record.experimentId === 'scoped' && record.kind === 'initial',
  );
  assert(initialRevision);
  const preview = await manager
    .snapshots('reflection')
    .show(string(initialRevision.ref));
  assert.equal(
    preview.applicationAllowed,
    true,
    JSON.stringify(preview.restrictions),
  );
  assert.equal(
    object(
      (
        initialRevision.sourceRoots as import('../../src/contracts/index.js').JsonValue[]
      )[0],
    ).path,
    join(root, 'prompt.md'),
  );

  assert.equal(
    new Set(completed.map((fact) => object(fact.result).evolutionId)).size,
    1,
  );

  interruption = new AbortController();
  await assert.rejects(
    manager.run(recipePath, { id: 'changed', signal: interruption.signal }),
    /interrupt after Reflection/,
  );
  const beforeChangedResume = generations.length;
  await writeFile(
    join(root, 'reflection.yaml'),
    JSON.stringify(config('./changed-goal.md')),
  );
  await writeFile(recipePath, JSON.stringify(recipe));
  await writeFile(policyPath, JSON.stringify(policy));
  const continued = await manager.run(recipePath, {
    id: 'changed',
    resume: true,
  });
  assert.equal(continued.status, 'succeeded');
  assert.equal(generations.length, beforeChangedResume);
  assert.equal(initializations, 2);
  await writeFile(policyPath, JSON.stringify(policy));
  const fresh = await manager.run(recipePath, { id: 'fresh' });
  assert.equal(fresh.status, 'succeeded');
  assert.equal(generations.at(-1)?.goal, 'changed root goal');

  generatorInterruption = new AbortController();
  const beforeGeneratorInterruption = generations.length;
  await assert.rejects(
    manager.run(recipePath, {
      id: 'generator-interrupted',
      signal: generatorInterruption.signal,
    }),
    /interrupt Reflection generator/,
  );
  assert.equal(generations.length, beforeGeneratorInterruption + 1);
  const retried = await manager.run(recipePath, {
    id: 'generator-interrupted',
    resume: true,
  });
  assert.equal(retried.status, 'succeeded');
  assert.equal(generations.length, beforeGeneratorInterruption + 2);

  policy.steps = [
    {
      id: 'parallel',
      type: 'foreach',
      foreach: [1, 2],
      as: 'item',
      key: '${{ item }}',
      concurrency: 2,
      steps: [{ id: 'work2', type: 'invoke', use: 'worker' }],
    },
  ];
  policy.output = {};
  await writeFile(policyPath, JSON.stringify(policy));
  const beforeRejected = initializations;
  await assert.rejects(
    manager.run(recipePath, { id: 'parallel' }),
    /parallel/i,
  );
  assert.equal(initializations, beforeRejected);

  // A registered Policy is never a plugin implementation for a requirement.
  registry.registerPolicy('scoped.child', policyPath);
  policy.require = { child: { contract: worker.contract.id } };
  policy.defaults = {
    bindings: { child: { plugin: 'scoped.child', config: {} } },
  };
  policy.steps = [];
  await writeFile(policyPath, JSON.stringify(policy));
  const { reflection: _reflection, ...withoutReflection } = recipe;
  await writeFile(recipePath, JSON.stringify(withoutReflection));
  await assert.rejects(
    manager.run(recipePath, { id: 'child-policy' }),
    /Unknown plugin scoped.child/,
  );
  assert.equal(initializations, beforeRejected);
});
