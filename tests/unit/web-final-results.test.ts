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
import { finalResults } from '../../src/entries/web/analysis/final-results.js';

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
    { kind: 'measurement', ref: 'last', path: '/history/0/measurementRef' },
  ];
  const final = finalResults(references, [
    measurement('baseline-score', 'baseline', 1),
    measurement('chosen', 'delivery', 0),
    measurement('last', 'unrelated', 100),
  ]);
  assert.deepEqual(final.candidates, ['delivery']);
  assert.deepEqual(final.measurementRefs, ['chosen']);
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
  assert.deepEqual(final.measurementRefs, ['train', 'test']);
  assert.deepEqual(finalResults([], records), {
    candidates: [],
    measurementRefs: [],
    missingMeasurements: [],
  });
  assert.deepEqual(
    finalResults(
      [{ kind: 'measurement', ref: 'missing', path: '/result' }],
      records,
    ),
    { candidates: [], measurementRefs: [], missingMeasurements: ['missing'] },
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
  assert.deepEqual(result.measurementRefs, ['chosen']);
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
    assert.deepEqual(result.measurementRefs, ['base']);
    assert.equal(result.retestRef, 'slower');
    const missing = finalResults(references, [slower]);
    assert.deepEqual(missing.candidates, ['baseline']);
    assert.deepEqual(missing.missingMeasurements, ['base']);
  }
  assert.equal(
    finalResults(
      [{ kind: 'measurement', ref: 'base', path: '/finalMeasurementRef' }],
      [baseline],
    ).measurementRefs.length,
    1,
  );
});

test('an explicit candidate survives absent or conflicting measurements, including task deliveries', () => {
  const candidate: ResultReference = {
    kind: 'candidate',
    ref: 'winner',
    path: '/candidateRef',
  };
  assert.deepEqual(finalResults([candidate], []).candidates, ['winner']);
  const replay: ResultReference = {
    kind: 'measurement',
    ref: 'other',
    path: '/finalMeasurementRef',
  };
  const records = [measurement('other', 'another', 100)];
  const delivery = finalResults([candidate, replay], records, {
    finalFeasible: false,
  });
  assert.deepEqual(delivery.candidates, ['winner']);
  assert.deepEqual(delivery.measurementRefs, []);
  assert.equal(delivery.retestRef, 'other');
  assert.ok(delivery.conflict);
  const nested = finalResults(
    [
      { ...candidate, path: '/deliveries/0/candidateRef' },
      { ...replay, path: '/deliveries/0/measurementRef' },
      { ...replay, path: '/deliveries/1/measurementRef', ref: 'missing' },
      { ...candidate, path: '/deliveries/1/candidateRef', ref: 'next' },
    ],
    records,
  );
  assert.deepEqual(nested.candidates, ['winner', 'next']);
  assert.deepEqual(nested.missingMeasurements, ['missing']);
  assert.deepEqual(nested.measurementRefs, []);
  const noSelection = finalResults([candidate], [], {
    status: 'no-feasible-configuration',
  });
  assert.ok(noSelection.noFeasible);
  assert.deepEqual(noSelection.candidates, []);
});

test('unresolved explicit candidates cannot be replaced with the owner of a different score', () => {
  const result = finalResults(
    [{ kind: 'measurement', ref: 'sample', path: '/measurementRef' }],
    [measurement('sample', 'other', 1)],
    { candidateRef: 'unowned', measurementRef: 'sample' },
  );
  assert.deepEqual(result.candidates, []);
  assert.deepEqual(result.measurementRefs, []);
  assert.equal(result.conflict, true);
});

test('declared delivery pointers take precedence over a search winner and a development baseline', () => {
  const result = finalResults(
    [
      { kind: 'candidate', path: '/bestCandidateRef', ref: 'search' },
      { kind: 'measurement', path: '/bestMeasurementRef', ref: 'dev' },
      {
        kind: 'measurement',
        path: '/baselineMeasurementRef',
        ref: 'dev-original',
      },
      { kind: 'measurement', path: '/finalMeasurementRef', ref: 'dev' },
      { kind: 'candidate', path: '/final/chosen', ref: 'original' },
      { kind: 'measurement', path: '/final/sample', ref: 'heldout' },
      { kind: 'measurement', path: '/final/control', ref: 'heldout' },
    ],
    [measurement('dev', 'search', 10), measurement('heldout', 'original', 7)],
    { candidateFeasible: false },
    {
      candidateRef: '/final/chosen',
      measurementRef: '/final/sample',
      baselineMeasurementRef: '/final/control',
    },
  );
  assert.deepEqual(result.candidates, ['original']);
  assert.deepEqual(result.measurementRefs, ['heldout']);
  assert.equal(result.baselineRef, 'heldout');
  assert.equal(result.confirmation, 'heldout');
  assert.equal(result.retestRef, 'dev');
});

test('a declared final fallback survives rejection of the searched configuration', () => {
  const result = finalResults(
    [
      { kind: 'candidate', path: '/candidateRef', ref: 'base' },
      { kind: 'measurement', path: '/finalMeasurementRef', ref: 'base-sample' },
    ],
    [measurement('base-sample', 'base', 2)],
    { status: 'no-feasible-configuration', finalFeasible: false },
    { candidateRef: '/candidateRef', measurementRef: '/finalMeasurementRef' },
  );
  assert.deepEqual(result.candidates, ['base']);
  assert.deepEqual(result.measurementRefs, ['base-sample']);
  assert.equal(result.noFeasible, undefined);
});
