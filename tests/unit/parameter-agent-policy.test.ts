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

import { unusedApplicationActions } from '../helpers/application.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RuntimeContext,
  inferencebenchContract,
  type JsonObject,
} from '../../src/contracts/index.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { Policy } from '../../src/runtime/policy/index.js';
import { pointerValue } from '../../src/runtime/evolution/resources.js';
import { Recipe } from '../../src/runtime/loaders/recipe.js';
import { registerBuiltins } from '../../src/runtime/builtins.js';
import { object } from '../../src/shared/json.js';

test('policy.parameter-agent loads default evolution resources with either Reflection switch value', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-parameter-defaults-'));
  const registry = new Registry();
  t.after(async () => {
    await registry.dispose();
    await rm(root, { recursive: true, force: true });
  });
  await registerBuiltins(registry);
  const inactive = {
    configSchema: { type: 'object', additionalProperties: false },
    async create() {
      throw new Error('Loading must not execute plugins');
    },
  };
  registry.registerApplication({
    ...inactive,
    id: 'custom.application',
    actions: unusedApplicationActions,
  });
  registry.registerOperation({
    ...inactive,
    id: 'custom.evaluator',
    contract: inferencebenchContract,
  });
  await writeFile(join(root, 'prompt.md'), 'User supplied prompt');
  const declaration = {
    schemaVersion: 'rsi.recipe/v1',
    id: 'parameter-defaults',
    application: { plugin: 'custom.application' },
    policy: { id: 'policy.parameter-agent', config: {} as JsonObject },
    bindings: {
      proposer: { config: { prompt: './prompt.md' } },
      evaluator: { plugin: 'custom.evaluator' },
    },
  };
  const options = { sourcePath: join(root, 'recipe.yaml') };
  const standard = await Recipe.fromJSON(declaration, registry, options);
  assert.equal(standard.memory?.evidenceView, 'training');
  assert.equal(standard.reflection, undefined);
  assert.equal(
    standard.bindings.proposer!.config.prompt,
    join(root, 'prompt.md'),
  );
  assert.equal(
    standard.bindings.proposer!.config.evidenceView,
    'training-summary',
  );
  for (const reflection of [false, true]) {
    const loaded = await Recipe.fromJSON(
      { ...declaration, reflection },
      registry,
      options,
    );
    assert.equal(Boolean(loaded.reflection), reflection);
    if (reflection) assert.deepEqual(loaded.reflection?.targets, {});
    const reloaded = await Recipe.fromJSON(loaded.toJSON(), registry, options);
    assert.deepEqual(reloaded.reflection, loaded.reflection);
  }

  await writeFile(
    join(root, 'reflection.yaml'),
    JSON.stringify({ targets: { include: { proposer: '*' } } }),
  );
  const missingSkill = {
    ...declaration,
    reflection: { configFile: './reflection.yaml' },
    bindings: {
      ...declaration.bindings,
      proposer: { config: { skills: ['./missing-skill'] } },
    },
  };
  await assert.rejects(
    Recipe.fromJSON(missingSkill, registry, options),
    /skills.*cannot read resource/,
  );
  declaration.policy.config = { maxTrials: null };
  await assert.rejects(
    Recipe.fromJSON(declaration, registry, options),
    /maxTrials/,
  );
});

test('the parameter-agent example authorizes its local tuning prompt, skill and specialist role prompts for Reflection', async (t) => {
  const registry = new Registry();
  t.after(() => registry.dispose());
  await registerBuiltins(registry);
  const directory = fileURLToPath(
    new URL(
      '../../examples/artifacts/inference/parameter-agent/',
      import.meta.url,
    ),
  );
  const recipe = await Recipe.load(join(directory, 'recipe.yaml'), registry);
  const resources = recipe.reflection?.targets.proposer?.resources ?? [];
  assert.deepEqual(
    Object.fromEntries(
      resources.map((pointer) => [
        pointer,
        pointerValue(recipe.bindings.proposer!.config, pointer),
      ]),
    ),
    {
      '/prompt': join(directory, 'prompts/tuning.md'),
      '/skills/0': join(directory, 'skills/vllm-ascend-tuning'),
      '/subagents/0/prompt': join(directory, 'roles/scheduler.md'),
      '/subagents/1/prompt': join(directory, 'roles/ascend-runtime.md'),
      '/subagents/2/prompt': join(directory, 'roles/research-scout.md'),
    },
  );
});

test('policy.parameter-agent follows selector decisions and returns the measured incumbent before constraints are met', async () => {
  const registry = new Registry();
  try {
    await registerBuiltins(registry);
    const policy = await Policy.load(
      registry.policy('policy.parameter-agent'),
      registry,
    );
    const events: string[] = [];
    const result = object(
      await policy.execute({
        context: new RuntimeContext().extend({
          signal: new AbortController().signal,
        }),
        application: {},
        checkpoint: async () => {},
        input: { candidateRef: 'baseline' },
        config: { maxTrials: 3, candidatesPerRound: 2 },
        async invoke(binding, raw): Promise<JsonObject> {
          const input = object(raw);
          events.push(
            `${binding}:${input.candidateRef ?? input.parent ?? input.candidateMeasurementRef}`,
          );
          if (binding === 'evaluator') {
            return { measurementRef: `m-${input.candidateRef}` };
          }
          if (binding === 'proposer') {
            assert.equal(Object.hasOwn(input, 'memoryRef'), false);
            if (input.parent === 'baseline') {
              assert.equal(input.maxCandidates, 2);
              assert.deepEqual(input.evidenceRefs, ['m-baseline']);
              assert.deepEqual(input.sources, [{ candidateRef: 'baseline' }]);
              return {
                status: 'batch',
                candidates: [
                  {
                    candidateRef: 'rejected',
                    diffRef: 'rejected-diff',
                    rationale: 'Try a larger batch',
                  },
                  {
                    candidateRef: 'progress',
                    diffRef: 'progress-diff',
                    rationale: 'Try a smaller batch',
                  },
                ],
              };
            }
            if (input.parent === 'progress') {
              assert.equal(input.maxCandidates, 1);
              assert.deepEqual(input.evidenceRefs, [
                'm-baseline',
                'm-rejected',
                'm-progress',
              ]);
              return {
                status: 'created',
                candidateRef: 'single',
                diffRef: 'single-diff',
                rationale: 'Try one more parameter set',
              };
            }
            throw new Error('Unexpected extra proposal');
          }
          assert.equal(binding, 'selector');
          const candidate = String(input.candidateMeasurementRef).slice(2);
          const accepted = ['progress', 'single'].includes(candidate);
          assert.equal(
            input.incumbentMeasurementRef,
            candidate === 'single' ? 'm-progress' : 'm-baseline',
          );
          const selected = accepted ? candidate : 'baseline';
          return {
            accepted,
            candidateFeasible: candidate === 'rejected',
            selectedCandidateRef: selected,
            reason: accepted ? 'Constraints improved' : 'Retain incumbent',
            decisionRef: 'decision',
            measurementRef: `m-${selected}`,
            metric: 'requestThroughput',
            incumbentValue: 10,
            candidateValue: 9,
            selectedValue: 10,
          };
        },
      }),
    );
    assert.deepEqual(events, [
      'evaluator:baseline',
      'selector:m-baseline',
      'proposer:baseline',
      'evaluator:rejected',
      'selector:m-rejected',
      'evaluator:progress',
      'selector:m-progress',
      'proposer:progress',
      'evaluator:single',
      'selector:m-single',
    ]);
    assert.equal(result.status, 'no-feasible-configuration');
    assert.equal(result.candidateFeasible, false);
    assert.equal(Object.hasOwn(result, 'memoryRef'), false);
    assert.equal(result.stopReason, 'max-trials');
    assert.equal(result.baselineCandidateRef, 'baseline');
    assert.equal(result.baselineMeasurementRef, 'm-baseline');
    assert.equal(result.candidateRef, 'single');
    assert.equal(result.measurementRef, 'm-single');
    assert.ok(Array.isArray(result.trials));
    assert.deepEqual(
      result.trials.map((trial) => object(trial).accepted),
      [false, true, true],
    );
    assert.deepEqual(
      result.trials.map((trial) => object(trial).candidateFeasible),
      [true, false, false],
    );
  } finally {
    await registry.dispose();
  }
});

for (const scenario of ['empty', 'recover', 'cancel'] as const) {
  test(`policy.parameter-agent bounds empty proposal retries: ${scenario}`, async () => {
    const registry = new Registry();
    const abort = new AbortController();
    const stopped = new Error('Experiment cancelled');
    let proposals = 0;
    let evaluations = 0;
    try {
      await registerBuiltins(registry);
      const policy = await Policy.load(
        registry.policy('policy.parameter-agent'),
        registry,
      );
      const execution = policy.execute({
        context: new RuntimeContext().extend({ signal: abort.signal }),
        application: {},
        checkpoint: async () => {},
        input: { candidateRef: 'baseline' },
        config: { maxTrials: 4, candidatesPerRound: 2 },
        async invoke(binding, raw): Promise<JsonObject> {
          const input = object(raw);
          if (binding === 'evaluator') {
            evaluations++;
            return { measurementRef: `m-${input.candidateRef}` };
          }
          if (binding === 'selector')
            return {
              accepted: true,
              candidateFeasible: true,
              selectedCandidateRef:
                evaluations === 1 ? 'baseline' : 'candidate',
              measurementRef: input.candidateMeasurementRef,
              reason: 'Measured improvement',
              decisionRef: 'decision',
              metric: 'score',
              incumbentValue: 1,
              candidateValue: 2,
              selectedValue: 2,
            };
          assert.equal(binding, 'proposer');
          proposals++;
          assert.equal(input.maxCandidates, 2);
          const previous = object(input.observations).previousNoChangeReason;
          if (proposals === 2 && scenario !== 'empty') {
            assert.equal(previous, 'Research another mechanism');
            return {
              status: 'created',
              candidateRef: 'candidate',
              diffRef: 'diff',
              rationale: 'A testable change',
            };
          }
          if (proposals === 3) {
            assert.equal(
              input.parent,
              scenario === 'empty' ? 'baseline' : 'candidate',
            );
            assert.equal(
              previous,
              scenario === 'empty' ? 'Research another mechanism' : null,
            );
          }
          if (proposals === 4) {
            assert.equal(
              input.parent,
              scenario === 'empty' ? 'baseline' : 'candidate',
            );
            assert.equal(previous, 'Research another mechanism');
            if (scenario === 'cancel') abort.abort(stopped);
          }
          return {
            status: 'no-change',
            candidateRef: input.parent,
            diffRef: null,
            rationale: 'Research another mechanism',
          };
        },
      });
      if (scenario === 'cancel') {
        await assert.rejects(execution, (error: unknown) => error === stopped);
      } else {
        const result = object(await execution);
        assert.equal(result.stopReason, 'max-proposal-rounds');
        assert.equal(
          result.candidateRef,
          scenario === 'empty' ? 'baseline' : 'candidate',
        );
        assert.equal(
          result.measurementRef,
          scenario === 'empty' ? 'm-baseline' : 'm-candidate',
        );
        assert.equal(
          Array.isArray(result.trials) && result.trials.length,
          scenario === 'empty' ? 0 : 1,
        );
      }
      assert.equal(proposals, 4);
      assert.equal(evaluations, scenario === 'empty' ? 1 : 2);
    } finally {
      await registry.dispose();
    }
  });
}
