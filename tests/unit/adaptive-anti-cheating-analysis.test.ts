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
  RuntimeContext,
  type JsonObject,
  proposerContract,
} from '../../src/contracts/index.js';
import { digest } from '../../src/shared/json.js';
import { validate } from '../../src/shared/schema.js';
import {
  callScope,
  workerServices,
} from '../../src/runtime/manager/capabilities.js';
import {
  currentAnalysis,
  verifyTrainingAnalysis,
} from '../../src/runtime/manager/training-analysis.js';
import { protocol } from '../helpers/official-evaluation.js';

const ref = 'measurement-' + digest('training');
const sourceCallId = 'call-' + digest('analyzer').slice(0, 32);
const analysis = {
  sourceCallId,
  evidenceRefs: [ref],
  failureClusters: ['Repeated order mismatch'],
};
const input = {
  parent: 'parent',
  goal: 'Propose',
  evidenceRefs: [ref],
  observations: { trainingAnalysis: analysis },
};

test('a proposal cannot declare new handles, claim grades or mix another evidence set into trainingAnalysis', () => {
  validate(proposerContract.input_schema, input);
  for (const override of [
    { evidenceRefs: ['artifact:' + digest('answer')] },
    { evidenceRefs: [] },
    { evidenceRefs: [ref, ref] },
    { sourceCallId: '../../other' },
    { failureClusters: [{ expectedAnswer: 'protected' }] },
    { failureClusters: [' '] },
    { meanReward: 1 },
    { skipValidation: true },
  ])
    assert.throws(() =>
      validate(proposerContract.input_schema, {
        ...input,
        observations: { trainingAnalysis: { ...analysis, ...override } },
      }),
    );
  assert.throws(
    () => currentAnalysis({ ...input, evidenceRefs: [] }),
    /current proposal evidence/,
  );
  assert.throws(
    () =>
      currentAnalysis({
        ...input,
        observations: {
          trainingAnalysis: {
            ...analysis,
            failureClusters: ['甲'.repeat(3000)],
          },
        },
      }),
    /8192 bytes/,
  );
});

function fixture() {
  const p = protocol();
  const scope = { training: p.splits.train, protocol: p };
  const experimentId = 'experiment';
  const revision = 'revision';
  const base = {
    experimentId,
    status: 'succeeded',
    parentCallId: 'root',
    protocolDigest: digest(p),
  };
  const measurement: JsonObject = {
    experimentId,
    status: 'succeeded',
    ref,
    candidateRef: input.parent,
    callId: 'train',
  };
  const train: JsonObject = {
    ...base,
    bindingId: 'evaluator',
    input: { taskIds: p.splits.train },
    output: { measurementRef: ref },
  };
  const analyzer: JsonObject = {
    ...base,
    callId: sourceCallId,
    pluginArtifactDigest: 'generated',
    policyRevisionRef: revision,
    path: 'steps/analyze',
    output: { trainingAnalysis: analysis },
  };
  const read: JsonObject = {
    experimentId,
    callId: sourceCallId,
    attempt: sourceCallId,
    view: 'training-summary',
    refs: [ref],
  };
  const ctx = new RuntimeContext().extend({
    experimentId,
    bindingId: 'proposer',
    signal: new AbortController().signal,
    facts: {
      async read(kind: string, key: string) {
        if (kind === 'measurements' && key === ref) return measurement;
        if (kind === 'calls' && key === 'train') return train;
        if (kind === 'calls' && key === sourceCallId) return analyzer;
        throw new Error('Unexpected read');
      },
      async list(kind: string) {
        assert.equal(kind, 'plugin-reads');
        return [read];
      },
      async write() {
        throw new Error('Unexpected write');
      },
    },
  });
  const check = (consumer: RuntimeContext = ctx, paths = ['steps/analyze']) =>
    verifyTrainingAnalysis(
      consumer,
      scope,
      {
        plugin: 'proposer.agent',
        config: { evidenceView: 'training-summary' },
      },
      input.parent,
      analysis,
      revision,
      paths,
    );
  return { ctx, measurement, train, analyzer, read, check };
}
test('a finding needs matching training, producer, output, Policy dependency and read receipts from the successful attempt', async () => {
  const control = fixture();
  await control.check();
  await assert.rejects(control.check(control.ctx, []), /unverified/);
  for (const [target, overrides] of [
    [
      'measurement',
      [
        { experimentId: 'other' },
        { candidateRef: 'other' },
        { status: 'failed' },
      ],
    ],
    [
      'train',
      [
        { input: { taskIds: ['v1'] } },
        { input: { taskIds: ['t1', 'h1'] } },
        { bindingId: '_official' },
        { protocolDigest: 'other' },
      ],
    ],
    [
      'analyzer',
      [
        { status: 'failed' },
        { policyRevisionRef: 'old' },
        { experimentId: 'other' },
        { pluginArtifactDigest: null },
        { attemptId: 'retry' },
        {
          output: {
            trainingAnalysis: { ...analysis, failureClusters: ['altered'] },
          },
        },
      ],
    ],
    [
      'read',
      [
        { attempt: 'earlier' },
        { callId: 'other' },
        { view: 'execution' },
        { refs: [] },
        { experimentId: 'other' },
      ],
    ],
  ] as const) {
    for (const patch of overrides) {
      const f = fixture();
      Object.assign(f[target], patch);
      await assert.rejects(
        f.check(),
        /denied|proposal parent/i,
        JSON.stringify(patch),
      );
    }
  }
});
test('readEvidence and view restrictions survive trainingAnalysis and observations cannot authorize a focused read', async () => {
  const { ctx, check } = fixture();
  await assert.rejects(
    check(callScope(ctx, 'proposer', { services: [], invoke: [] })),
    /Denied readEvidence/,
  );
  await assert.rejects(
    check(
      callScope(ctx, 'proposer', {
        services: ['readEvidence'],
        invoke: [],
        evidence: 'execution',
      }),
    ),
    /Denied trainingAnalysis/,
  );
  const service = workerServices(
    ctx,
    { ...input, evidenceRefs: [] },
    {
      services: ['readEvidence', 'readMeasurement'],
      evidence: 'training-summary',
      invoke: [],
    },
    { services: ['readEvidence', 'readMeasurement'] },
    protocol(),
    {},
    new Set(),
    'contract.proposer',
  );
  await assert.rejects(
    service('readEvidence', [[ref], { itemIds: ['t1'] }]),
    /outside call inputs/,
  );
  await assert.rejects(service('readMeasurement', [ref]), /outside invocation/);
});
