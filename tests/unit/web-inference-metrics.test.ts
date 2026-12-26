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
import type { MeasurementSummary } from '../../web/api/observation-client.js';
import { finalResults } from '../../src/entries/web/analysis/final-results.js';
import { candidateScores } from '../../src/entries/web/analysis/candidate-scores.js';
import {
  primaryMetric,
  primaryScore,
  metricValue,
} from '../../src/shared/observation/measurement-score.js';

function measurement(ref: string, value: number): MeasurementSummary {
  return {
    ref,
    candidateRef: `candidate-${ref}`,
    callId: `call-${ref}`,
    status: 'succeeded',
    coverage: 'complete',
    comparisonKey: 'same-workload',
    startedAt: `2026-11-12T00:0${ref === 'baseline' ? 0 : 1}:00Z`,
    finishedAt: null,
    metrics: [
      {
        name: 'inputThroughput',
        definitionRef: 'input',
        unit: 'tokens/sec',
        description: '',
        status: 'unavailable',
        reason: 'Missing input statistic',
        values: {},
      },
      {
        name: 'outputThroughput',
        definitionRef: 'output',
        unit: 'tokens/sec',
        description: '',
        status: 'available',
        reason: null,
        values: { value },
      },
      {
        name: 'tpotP90',
        definitionRef: 'tpot',
        unit: 'ms',
        description: '',
        status: 'available',
        reason: null,
        values: { value: 52.9 },
      },
    ],
  };
}

test('inference candidate scores include optimization rounds even when only baseline has a validation label', () => {
  const baseline = measurement('baseline', 3523.724);
  const trial = measurement('trial', 6028.1922);
  const { group, scores } = candidateScores(
    [baseline, trial],
    (ref) => (ref === 'baseline' ? 'Validation set' : 'Other'),
    finalResults([], []),
  );
  assert.equal(group?.name, 'outputThroughput');
  assert.equal(scores.get('candidate-baseline')?.value, 3523.724);
  assert.equal(scores.get('candidate-trial')?.value, 6028.1922);
  const other = measurement('other', 9999);
  other.comparisonKey = 'another-workload';
  assert.equal(
    candidateScores(
      [baseline, trial, other],
      () => 'Other',
      finalResults([], []),
    ).scores.has('candidate-other'),
    false,
  );
});

test('throughput columns preserve zero and missing or failed metrics never substitute latency', () => {
  const row = measurement('baseline', 0);
  const metric = primaryMetric(row.metrics)!;
  assert.equal(metric.name, 'outputThroughput');
  assert.equal(primaryScore(row), 0);
  assert.equal(
    primaryScore({
      ...row,
      metrics: row.metrics.filter((item) => item.name !== 'outputThroughput'),
    }),
    null,
  );
  assert.equal(
    metricValue(
      {
        ...row,
        metrics: row.metrics.filter((item) => item.name !== 'outputThroughput'),
      },
      metric,
    ),
    null,
  );
  assert.equal(metricValue({ ...row, status: 'failed' }, metric), null);
  assert.equal(
    metricValue(
      { ...row, metrics: [{ ...metric, unit: 'other-unit' }] },
      metric,
    ),
    null,
  );
});

test('the delivered workload determines comparable scores and preserves a returned zero', () => {
  const earlier = measurement('baseline', 999);
  const baseline = {
    ...earlier,
    ref: 'matching',
    comparisonKey: 'target',
    metrics: measurement('matching', 10).metrics,
  };
  const trial = { ...measurement('trial', 0), comparisonKey: 'target' };
  const other = {
    ...measurement('trial-test', 98),
    candidateRef: trial.candidateRef,
    comparisonKey: 'target',
  };
  const rows = [earlier, baseline, trial, other];
  const delivery = finalResults(
    [
      { kind: 'candidate', path: '/candidateRef', ref: trial.candidateRef },
      { kind: 'measurement', path: '/measurementRef', ref: trial.ref },
      { kind: 'measurement', path: '/testMeasurementRef', ref: other.ref },
    ],
    rows,
  );
  const { group, scores } = candidateScores(rows, () => 'Other', delivery);
  assert.equal(group?.comparisonKey, 'target');
  assert.equal(scores.get(trial.candidateRef)?.value, 0);
  assert.equal(scores.get(baseline.candidateRef)?.value, 10);
});

test('an unverified or failed delivery cannot borrow a successful score from the same candidate', () => {
  const trial = measurement('trial', 93);
  const failed = {
    ...measurement('failure', 85),
    status: 'failed',
    candidateRef: trial.candidateRef,
  };
  const baseline = measurement('baseline', 70);
  const rows = [trial, failed, baseline];
  for (const ref of ['missing', baseline.ref, failed.ref]) {
    const delivery = finalResults(
      [
        { kind: 'candidate', path: '/candidateRef', ref: trial.candidateRef },
        { kind: 'measurement', path: '/measurementRef', ref },
      ],
      rows,
    );
    const { scores } = candidateScores(rows, () => 'Other', delivery);
    assert.equal(scores.get(trial.candidateRef)?.value ?? null, null);
  }
});
