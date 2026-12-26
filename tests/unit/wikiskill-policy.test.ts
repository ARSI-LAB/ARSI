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

import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';
import { RuntimeContext, type JsonObject } from '../../src/contracts/index.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { registerBuiltins } from '../../src/runtime/builtins.js';
import { Policy } from '../../src/runtime/policy/index.js';
import { object, string } from '../../src/shared/json.js';

async function loadWikiPolicy(t: TestContext): Promise<Policy> {
  const registry = new Registry();
  t.after(() => registry.dispose());
  await registerBuiltins(registry);
  return Policy.load('src/policies/wikiskill/policy.yaml', registry);
}

test('WikiSkill Memory observes training and excludes baseline and held-out steps', async (t) => {
  const policy = await loadWikiPolicy(t);
  assert.deepEqual(policy.defaults.memory, { configFile: './memory.yaml' });
  const memory = object(
    parse(await readFile('src/policies/wikiskill/memory.yaml', 'utf8')),
  );
  assert.deepEqual(memory.trigger, { on: 'after-step', step: 'train' });
  assert.deepEqual(object(memory.evidence).excludeSteps, [
    'baseline',
    'baseline_score',
    'validate',
    'test',
  ]);
});

test('WikiSkill skips no-change evaluation, retains the incumbent across rejection, stops at target and resumes without repeated calls', async (t) => {
  const policy = await loadWikiPolicy(t);
  const scores: Record<string, number> = { h0: 0.5, c1: 0.8, c2: 0.7, c3: 1 };
  const measurements = new Map<string, { candidate: string; score: number }>();
  const evaluations: JsonObject[] = [];
  const parents: string[] = [];
  let checkpoint: JsonObject = {};
  let proposals = 0;
  const input = { candidateRef: 'h0' };
  const config = {
    maxRounds: 8,
    stopAtScore: 1,
    dataset: {
      trainTaskIds: ['train'],
      validationTaskIds: ['val'],
      testTaskIds: ['test'],
    },
  };
  const options = {
    application: {},
    context: new RuntimeContext().extend({
      signal: new AbortController().signal,
    }),
    checkpoint: async (value: JsonObject) => {
      checkpoint = value;
    },

    invoke: async (name: string, raw: unknown): Promise<JsonObject> => {
      const value = object(raw);
      if (name === 'evaluator') {
        evaluations.push(value);
        const ref = `m${evaluations.length}`;
        const candidate = string(value.candidateRef);
        measurements.set(ref, { candidate, score: scores[candidate]! });
        return { measurementRef: ref };
      }
      if (name === 'proposer') {
        parents.push(string(value.parent));
        assert.equal(Object.hasOwn(value, 'memoryRef'), false);
        const index = proposals++;
        return {
          status: index === 0 ? 'no-change' : 'created',
          candidateRef: index === 0 ? value.parent! : `c${index}`,
          diffRef: index === 0 ? null : `diff${index}`,
          rationale: index === 0 ? 'No useful edit.' : `Try skill ${index}.`,
        };
      }
      assert.equal(name, 'selector');
      const before = measurements.get(string(value.incumbentMeasurementRef))!;
      const after = measurements.get(string(value.candidateMeasurementRef))!;
      const accepted = after.score > before.score;
      return {
        accepted,
        candidateFeasible: true,
        selectedCandidateRef: accepted ? after.candidate : before.candidate,
        measurementRef: accepted
          ? value.candidateMeasurementRef!
          : value.incumbentMeasurementRef!,
        decisionRef: 'decision',
        reason: accepted ? 'Improved.' : 'Retain incumbent.',
        metric: 'meanReward',
        incumbentValue: before.score,
        candidateValue: after.score,
        selectedValue: accepted ? after.score : before.score,
      };
    },
  };
  const output = object(
    await policy.execute({ input: input, config: config, ...options }),
  );
  assert.equal(proposals, 4);
  assert.deepEqual(parents, ['h0', 'h0', 'c1', 'c1']);
  assert.equal(evaluations.length, 9);
  assert.deepEqual(evaluations.at(-1), {
    candidateRef: 'c3',
    taskIds: ['test'],
  });
  assert.equal(output.candidateRef, 'c3');
  assert.equal(Object.hasOwn(output, 'memoryRef'), false);
  assert.equal(output.testMeasurementRef, 'm9');
  const restored = await policy.execute({
    input: input,
    config: config,
    ...options,
    restore: checkpoint,
    invoke: async () => {
      throw new Error('Completed calls must not repeat');
    },
  });
  assert.deepEqual(restored, output);
});

test('WikiSkill full-score baseline stops only with an explicit threshold', async (t) => {
  const policy = await loadWikiPolicy(t);
  for (const threshold of [1, null]) {
    let trains = 0;
    const result = object(
      await policy.execute({
        input: { candidateRef: 'h0' },
        config: {
          maxRounds: 2,
          stopAtScore: threshold,
          dataset: {
            trainTaskIds: ['train'],
            validationTaskIds: ['val'],
            testTaskIds: [],
          },
        },
        application: {},
        context: new RuntimeContext().extend({
          signal: new AbortController().signal,
        }),
        checkpoint: async () => {},

        invoke: async (name, raw): Promise<JsonObject> => {
          const value = object(raw);
          if (name === 'evaluator') {
            if ((value.taskIds as string[])[0] === 'train') trains++;
            return { measurementRef: 'm1' };
          }
          if (name === 'selector')
            return {
              accepted: false,
              candidateFeasible: true,
              selectedCandidateRef: 'h0',
              measurementRef: 'm1',
              decisionRef: 'd',
              reason: 'Tie.',
              metric: 'meanReward',
              incumbentValue: 1,
              candidateValue: 1,
              selectedValue: 1,
            };
          return {
            status: 'no-change',
            candidateRef: 'h0',
            diffRef: null,
            rationale: 'No edit.',
          };
        },
      }),
    );
    assert.equal(trains, threshold === null ? 2 : 0);
    assert.equal(result.candidateRef, 'h0');
    assert.equal(result.testMeasurementRef, null);
  }
});
