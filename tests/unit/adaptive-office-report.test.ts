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
import {
  summarizeG3,
  type OfficeProtocol,
  type RunReceipt,
  validateManifest,
} from '../helpers/adaptive-office-report.js';
const protocol: OfficeProtocol = {
  digest: 'locked',
  train: ['t'],
  validation: ['v1', 'v2'],
  test: ['h'],
  metric: 'meanReward',
};
const directed: RunReceipt = {
  phase: 'directed',
  id: 'one',
  protocol: 'locked',
  completed: true,
  submissions: ['base', 'new'],
  training: [
    { ids: ['t'], rewards: [0.5], measurement: 'mt', candidate: 'base' },
  ],
  selected: 'base',
  validations: [
    {
      ids: ['v1', 'v2'],
      rewards: [0, 0.5],
      measurement: 'mv',
      candidate: 'base',
    },
    {
      ids: ['v1', 'v2'],
      rewards: [0, 0],
      measurement: 'mv2',
      candidate: 'new',
    },
  ],
  test: { ids: ['h'], rewards: [1], measurement: 'mh', candidate: 'base' },
  skills: ['plugins/office-base/skills/docs/SKILL.md'],
  plugins: [
    {
      revision: 'revision-1',
      binding: 'analysis',
      artifact: 'artifact-1',
      contract: 'contract-1',
      built: true,
      loaded: true,
      activated: true,
      action: 'add',
      implementation: 'diagnose',
      attempts: [],
    },
  ],
  usage: { evaluationTasks: 6 },
  elapsedMs: 400,
};
test('reports only G3 and separates activation from observed use', () => {
  const report = summarizeG3(protocol, [directed]);
  assert.deepEqual(report.groups, ['G3']);
  assert.equal(report.runs[0]?.observedUse, 'unknown');
  assert.equal(report.runs[0]?.knownTokens, null);
  assert.equal(report.runs[0]?.directedAcceptance, false);
  const verified = structuredClone(directed);
  verified.plugins[0]!.attempts.push({
    id: 'call1',
    attemptId: 'a1',
    path: 'steps/analyze',
    consumer: 'call2',
    consumerAttemptId: 'a2',
    consumerPath: 'steps/propose',
    consumerBinding: 'proposer',
    candidate: 'new',
    trainingMeasurement: 'mt',
    agentCall: 'agent-1',
  });
  for (const bad of [{ training: [] }, { usage: { evaluationTasks: 7 } }]) {
    assert.equal(
      summarizeG3(protocol, [{ ...verified, ...bad }]).runs[0]
        ?.directedAcceptance,
      false,
    );
  }
  const notDelivered = structuredClone(verified);
  delete notDelivered.plugins[0]!.attempts[0]!.agentCall;
  assert.equal(
    summarizeG3(protocol, [notDelivered]).runs[0]?.directedAcceptance,
    false,
  );
  const [used, unchanged] = summarizeG3(protocol, [
    verified,
    { ...directed, phase: 'autonomous', plugins: [], id: 'two' },
  ]).runs;
  assert.equal(used!.directedAcceptance, true);
  const replaced = structuredClone(verified);
  replaced.plugins[0]!.action = 'replace';
  assert.equal(
    summarizeG3(protocol, [replaced]).runs[0]?.directedAcceptance,
    false,
  );
  assert.equal(used!.test?.meanReward, 1);
  assert.equal(used!.validation?.meanReward, 0.25);
  assert.equal(used!.validation?.denominator, 2);
  const [lower] = summarizeG3(protocol, [
    {
      ...directed,
      selected: 'new',
      test: { ...directed.test!, candidate: 'new' },
    },
  ]).runs;
  assert.equal(lower?.validation?.meanReward, 0);
  assert.equal(lower?.protocolMatched, true);
  assert.equal(unchanged!.pluginChanges, 0);
  assert.equal(unchanged!.observedUse, 'unknown');
  for (const patch of [
    { validations: directed.validations.slice(0, 1) },
    { protocol: 'substitute' },
    { test: { ...directed.test!, ids: ['v1'] } },
    { test: { ...directed.test!, candidate: 'new' } },
    { test: undefined },
  ]) {
    const [run] = summarizeG3(protocol, [{ ...verified, ...patch }]).runs;
    assert.equal(run!.protocolMatched, false);
    assert.equal(run!.directedAcceptance, false);
    assert.equal(run!.test, null);
  }
});
test('G3 manifest must be complete before any external requests', async () => {
  await assert.rejects(
    validateManifest({}, process.cwd()),
    /manifest|protocol|G3/,
  );
  const splits = {
    train: ['workbuddy/t'],
    validation: ['workbuddy/v'],
    test: ['workbuddy/h'],
  };
  const declaration = {
    schemaVersion: 'arsi.g3/v1',
    protocol: {
      splits,
      dataset: { id: 'workbuddy-office', version: 'wb-bench-office-v1.0' },
      scoring: { rule: 'mean', metric: 'meanReward', range: [0, 1] },
      schedule: 'final',
    },
  };
  await assert.rejects(
    validateManifest(declaration, process.cwd()),
    /schedule/,
  );
  splits.test = [...splits.train];
  await assert.rejects(validateManifest(declaration, process.cwd()), /split/);
});
