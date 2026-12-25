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
import type {
  MeasurementSummary,
  ResultReference,
} from '../../web/api/observation-client.js';
import { finalResults } from '../../web/features/experiments/final-results.js';

function measurement(
  ref: string,
  candidateRef: string,
  value: number,
): MeasurementSummary {
  return {
    ref,
    candidateRef,
    callId: 'call',
    status: 'succeeded',
    coverage: 'complete',
    comparisonKey: 'conditions',
    startedAt: null,
    finishedAt: null,
    metrics: [
      {
        name: 'score',
        unit: 'native',
        status: 'available',
        values: { value },
        description: '',
        definitionRef: 'definition',
        reason: null,
      },
    ],
  };
}
test('final results follow returned nested deliveries, excluding baselines and later or higher unrelated scores', () => {
  const references: ResultReference[] = [
    { kind: 'candidate', ref: 'baseline', path: '/baseline' },
    { kind: 'candidate', ref: 'delivery', path: '/deliveries/0/candidateRef' },
    {
      kind: 'measurement',
      ref: 'chosen',
      path: '/deliveries/0/measurementRef',
    },
    { kind: 'measurement', ref: 'chosen', path: '/anotherRecordedReference' },
  ];
  const final = finalResults(references, [
    measurement('baseline-score', 'baseline', 1),
    measurement('chosen', 'delivery', 0),
    measurement('last', 'unrelated', 100),
  ]);
  assert.deepEqual(final.candidates, ['delivery']);
  assert.equal(final.scores.length, 1);
  assert.equal(final.scores[0]!.measurement.metrics[0]!.values.value, 0);
  assert.deepEqual(final.scores[0]!.paths, [
    '/deliveries/0/measurementRef',
    '/anotherRecordedReference',
  ]);
});
test('training and test results stay separate; absent or missing outputs never substitute arbitrary measurements', () => {
  const records = [
    measurement('train', 'candidate', 0.8),
    measurement('test', 'candidate', 0.7),
  ];
  const final = finalResults(
    [
      { kind: 'measurement', ref: 'train', path: '/measurementRef' },
      { kind: 'measurement', ref: 'test', path: '/testMeasurementRef' },
    ],
    records,
  );
  assert.deepEqual(
    final.scores.map(({ measurement }) => measurement.ref),
    ['train', 'test'],
  );
  assert.deepEqual(finalResults([], records), {
    candidates: [],
    scores: [],
    missingMeasurements: [],
  });
  assert.deepEqual(
    finalResults(
      [{ kind: 'measurement', ref: 'missing', path: '/result' }],
      records,
    ),
    { candidates: [], scores: [], missingMeasurements: ['missing'] },
  );
});

test('explicit parameter-search deliveries exclude baseline and historical trial references', () => {
  const references: ResultReference[] = [
    { kind: 'candidate', ref: 'baseline', path: '/baselineCandidateRef' },
    { kind: 'measurement', ref: 'base', path: '/baselineMeasurementRef' },
    { kind: 'candidate', ref: 'selected', path: '/candidateRef' },
    { kind: 'measurement', ref: 'chosen', path: '/measurementRef' },
    { kind: 'candidate', ref: 'historical', path: '/trials/0/candidateRef' },
    { kind: 'measurement', ref: 'trial', path: '/trials/0/measurementRef' },
  ];
  const result = finalResults(references, [
    measurement('base', 'baseline', 1),
    measurement('chosen', 'selected', 2),
    measurement('trial', 'historical', 3),
  ]);
  assert.deepEqual(result.candidates, ['selected']);
  assert.deepEqual(
    result.scores.map(({ measurement }) => measurement.ref),
    ['chosen'],
  );
  assert.deepEqual(
    finalResults(
      [
        { kind: 'candidate', ref: 'baseline', path: '/baselineCandidateRef' },
        { kind: 'candidate', ref: 'best', path: '/bestCandidateRef' },
      ],
      [],
    ).candidates,
    ['best'],
  );
});

test('a rejected replay stays separate from the delivered pair even with only top-level references', () => {
  const pair: ResultReference[] = [
    { kind: 'candidate', ref: 'baseline', path: '/bestCandidateRef' },
    { kind: 'measurement', ref: 'base', path: '/bestMeasurementRef' },
    { kind: 'measurement', ref: 'slower', path: '/finalMeasurementRef' },
  ];
  const baseline = measurement('base', 'baseline', 10);
  const slower = measurement('slower', 'ranked', 15);
  const full: ResultReference[] = [
    ...pair,
    {
      kind: 'measurement',
      ref: 'slower',
      path: '/delivery/candidateMeasurementRef',
    },
  ];
  for (const references of [pair, full]) {
    const result = finalResults(references, [baseline, slower]);
    assert.deepEqual(result.candidates, ['baseline']);
    assert.deepEqual(result.scores, [
      { measurement: baseline, paths: ['/bestMeasurementRef'] },
    ]);
    assert.equal(result.retestRef, 'slower');
    const missing = finalResults(references, [slower]);
    assert.deepEqual(missing.candidates, ['baseline']);
    assert.deepEqual(missing.missingMeasurements, ['base']);
  }
  assert.equal(
    finalResults(
      [{ kind: 'measurement', ref: 'base', path: '/finalMeasurementRef' }],
      [baseline],
    ).scores.length,
    1,
  );
});
