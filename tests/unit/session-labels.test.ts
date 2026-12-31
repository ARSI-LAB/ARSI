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

import { buildSessionLabels } from '../../src/entries/web/analysis/labels.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionLabel } from '../../src/shared/observation/session-label-model.js';
import type {
  CallSummary,
  MeasurementSummary,
} from '../../src/contracts/observation.js';
test('Session labels use creation provenance and evaluation paths independently', () => {
  const call = (
    callId: string,
    path: string,
    parentCallId: string | null = null,
  ): CallSummary => ({
    callId,
    path,
    parentCallId,
    bindingId: 'evaluation',
    pluginId: 'evaluator',
    status: 'succeeded',
    startedAt: null,
    finishedAt: null,
    error: null,
  });
  const measurement = (ref: string, callId: string): MeasurementSummary => ({
    ref,
    callId,
    candidateRef: 'old',
    status: 'succeeded',
    coverage: 'complete',
    comparisonKey: null,
    startedAt: null,
    finishedAt: null,
    metrics: [],
  });
  const labels = buildSessionLabels(
    [
      { ref: 'base', parentRef: null, artifactRef: 'a' },
      {
        ref: 'old',
        parentRef: 'base',
        artifactRef: 'b',
        originPath: 'loop/0/propose',
      },
      {
        ref: 'other',
        parentRef: 'base',
        artifactRef: 'c',
        originPath: 'loop/0/propose',
      },
      { ref: 'unknown', parentRef: 'old', artifactRef: 'd' },
    ],
    [
      call('base-call', 'init/baseline'),
      { ...call('proposal', 'loop/0/propose'), sessionId: 'session-1' },
      {
        ...call('later', 'opaque'),
        sessionId: 'session-8',
        stepPath: ['train'],
      },
      call('child', 'opaque', 'later'),
      call('nested', 'steps/outer/iteration-1/inner/iteration-2/validate'),
      call('nested-child', 'opaque', 'nested'),
    ],
    [
      measurement('m0', 'base-call'),
      measurement('m8', 'child'),
      measurement('nested-measurement', 'nested-child'),
    ],
  );
  assert.equal(labels.candidate('base'), 'Baseline');
  assert.match(labels.candidate('old'), /^Session 1 · \d$/);
  assert.notEqual(labels.candidate('old'), labels.candidate('other'));
  assert.match(labels.candidate('unknown'), /^Candidate \d$/);
  assert.equal(labels.stage('m0', 'policy.wikiskill'), 'Validation set');
  assert.equal(labels.stage('m0', 'policy.gym-rsi'), 'Validation set');
  assert.equal(
    labels.stage('nested-measurement', 'policy.gym-rsi'),
    'Validation set',
  );
  assert.equal(
    labels.stage('nested-measurement', 'policy.wikiskill'),
    'Validation set',
  );
  assert.equal(labels.stage('m0', 'policy.other'), 'Other');
  assert.equal(labels.stage('m8', 'policy.wikiskill'), 'Optimization set');
  assert.equal(labels.evaluation('m0'), 'Baseline evaluation');
  assert.equal(labels.evaluation('m8'), 'Session 8 · Training');
  assert.equal(labels.evaluation('nested-measurement'), 'Validation');
  assert.equal(sessionLabel('default'), null);
  assert.equal(sessionLabel(undefined), null);
});
test('Harness2 distinguishes task Sessions, branch variants, repeated attempts and reused baselines', () => {
  const variants = ['base', 'invariant', 'domain', 'compose'];
  const steps = [
    'execute_base',
    'execute_inv',
    'execute_dom',
    'execute_composed',
  ];
  const calls: CallSummary[] = [0, 1].flatMap((round) =>
    variants.map((variant, index) => ({
      callId: `r${round}-${variant}`,
      parentCallId: null,
      path: `loop/${round}/${variant}/key-a/${steps[index]}`,
      sessionId: 'session-' + (round + 1),
      sessionAttemptId: 'attempt-' + round,
      stepPath: [steps[index]!],
      bindingId: 'evaluator',
      pluginId: 'evaluator.agentbench',
      status: 'succeeded',
      startedAt: null,
      finishedAt: null,
      error: null,
    })),
  );
  const measurements: MeasurementSummary[] = calls.map((call, index) => ({
    ref: `m${index}`,
    callId: call.callId,
    candidateRef: index % 4 === 0 ? 'base' : `candidate-${index}`,
    status: 'succeeded',
    coverage: 'complete',
    comparisonKey: `task-${Math.floor(index / 4)}`,
    startedAt: `2026-11-03T0${index}:00:00Z`,
    finishedAt: null,
    metrics: [],
  }));
  calls.push({
    ...calls[1]!,
    callId: 'repeat',
    path: 'loop/0/invariant/key-b/execute_inv',
  });
  measurements.push({
    ...measurements[1]!,
    ref: 'repeat',
    callId: 'repeat',
    candidateRef: 'repeat',
  });
  const records = measurements.map((measurement, index) => ({
    ...measurement,
    item: {
      id: `item-${index}`,
      subjectKind: 'task',
      subjectId:
        index < 4 || index === 8 ? 'workbuddy/task-one' : 'workbuddy/task-two',
      parametersRef: null,
    },
  }));
  const proposerCalls = calls
    .filter((call) => !call.path!.includes('/base/'))
    .map((call) => {
      const branch = call.path!.includes('/invariant/')
        ? ['invariantProposer', 'propose_inv']
        : call.path!.includes('/domain/')
          ? ['domainProposer', 'propose_dom']
          : ['composer', 'compose_candidate'];
      return {
        ...call,
        callId: `proposal-${call.callId}`,
        bindingId: branch[0]!,
        pluginId: 'proposer.agent',
        path: call.path!.replace(/[^/]+$/, branch[1]!),
      };
    });
  calls.push(...proposerCalls);
  assert.equal(
    buildSessionLabels([], calls, measurements, records).isHarness,
    false,
  );
  const labels = buildSessionLabels(
    [
      { ref: 'base', parentRef: null, artifactRef: 'a' },
      {
        ref: 'candidate-1',
        parentRef: 'base',
        artifactRef: 'b',
        originPath: 'loop/0/invariant/key-a/propose_inv',
      },
      {
        ref: 'candidate-2',
        parentRef: 'base',
        artifactRef: 'c',
        originPath: 'loop/0/domain/key-a/propose_dom',
      },
      {
        ref: 'candidate-3',
        parentRef: 'base',
        artifactRef: 'd',
        originPath: 'loop/0/compose/key-a/compose_candidate',
      },
    ],
    calls,
    measurements,
    records,
    { taskIds: ['workbuddy/task-one', 'workbuddy/task-two'] },
  );
  assert.equal(labels.isHarness, true);
  assert.equal(labels.candidate('base'), 'Baseline');
  assert.equal(labels.candidate('candidate-1'), 'Session 1 · Invariant');
  assert.equal(labels.candidate('candidate-2'), 'Session 1 · Domain');
  assert.equal(labels.candidate('candidate-3'), 'Session 1 · Composed');
  assert.equal(labels.stage('m0'), 'Base');
  assert.equal(labels.evaluation('m0'), 'Session 1 · Base');
  assert.equal(labels.evaluation('m4'), 'Session 2 · Base');
  assert.equal(labels.evaluation('m1'), 'Session 1 · Invariant · 1');
  assert.equal(labels.evaluation('repeat'), 'Session 1 · Invariant · 2');
  assert.equal(labels.task('m0'), 'workbuddy/task-one');
  assert.equal(
    labels.evaluationGroup(['m0', 'm1', 'm2', 'm3']),
    'Session 1 · task-one',
  );
  assert.equal(labels.evaluationGroup(['m4', 'm5']), 'Session 2 · task-two');
  assert.equal(labels.evaluationGroup(['missing']), null);
  assert.equal(labels.harness('missing'), null);
  const ambiguous = buildSessionLabels([], calls, measurements, [
    ...records,
    {
      ...records[0]!,
      item: { ...records[0]!.item, subjectId: 'another-task' },
    },
  ]);
  assert.equal(ambiguous.task('m0'), null);
});

test('comparison policy identity is explicit and malformed task associations fall back', async () => {
  const { comparisonFromRecipe } = await import(
    '../../src/entries/web/analysis/policy-presentation.js'
  );
  const recipe = (id: string, taskIds: unknown = ['task']) => ({
    policy: { id, config: { dataset: { taskIds } } },
  });
  assert.deepEqual(comparisonFromRecipe(recipe('policy.harness2')), {
    taskIds: ['task'],
  });
  assert.equal(comparisonFromRecipe(recipe('policy.custom-harness2')), null);
  for (const ids of [[], ['same', 'same'], [''], null, 42])
    assert.equal(comparisonFromRecipe(recipe('policy.harness2', ids)), null);
});

test('historical comparison mapping ignores step names and falls back for missing or ambiguous associations', async () => {
  const { comparisonStages } = await import(
    '../../src/entries/web/analysis/policy-presentation.js'
  );
  const call = (
    callId: string,
    bindingId: string,
    pluginId: string,
    path: string,
  ): CallSummary => ({
    callId,
    bindingId,
    pluginId,
    path,
    parentCallId: 'root',
    status: 'succeeded',
    startedAt: null,
    finishedAt: null,
    error: null,
  });
  const calls = [
    call(
      'p',
      'invariantProposer',
      'proposer.agent',
      'renamed/nested/slot/edit',
    ),
    call('e', 'evaluator', 'evaluator.agentbench', 'renamed/nested/slot/score'),
  ];
  const candidates = [
    { ref: 'base', parentRef: null, artifactRef: 'a' },
    {
      ref: 'new',
      parentRef: 'base',
      artifactRef: 'b',
      originPath: calls[0]!.path,
    },
  ];
  const measurement: MeasurementSummary = {
    ref: 'm',
    callId: 'e',
    candidateRef: 'new',
    status: 'succeeded',
    coverage: 'complete',
    comparisonKey: null,
    startedAt: null,
    finishedAt: null,
    metrics: [],
  };
  const records = [
    {
      ...measurement,
      item: {
        id: 'i',
        subjectKind: 'task',
        subjectId: 'task',
        parametersRef: null,
      },
    },
  ];
  const policy = { taskIds: ['task'] };
  assert.equal(
    comparisonStages(
      policy,
      candidates,
      calls,
      [measurement],
      records,
    )?.evaluations.get('m')?.variant,
    'Invariant',
  );
  assert.equal(
    comparisonStages(
      policy,
      candidates,
      calls,
      [measurement],
      records,
    )?.candidates.get('new')?.session,
    'Task 1',
  );
  assert.equal(
    comparisonStages(null, candidates, calls, [measurement], records),
    null,
  );
  assert.equal(
    comparisonStages(policy, candidates, calls, [measurement], []),
    null,
  );
  assert.equal(
    comparisonStages(
      policy,
      candidates,
      [...calls, { ...calls[0]!, callId: 'duplicate' }],
      [measurement],
      records,
    ),
    null,
  );
  assert.equal(
    comparisonStages(
      policy,
      candidates,
      [{ ...calls[0]!, bindingId: 'unknown' }, calls[1]!],
      [measurement],
      records,
    ),
    null,
  );
  const reused = comparisonStages(
    policy,
    [candidates[0]!],
    calls,
    [{ ...measurement, candidateRef: 'base' }],
    records,
  );
  assert.equal(reused?.evaluations.get('m')?.variant, 'Invariant');
});
