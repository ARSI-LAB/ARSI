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

import { finalResults } from '../../src/entries/web/analysis/final-results.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ExperimentViewProvider } from '../../web/features/experiments/experiment-view.js';
import { Results } from '../../web/features/experiments/results.js';

function render(isHarness, details, status = 'succeeded') {
  const measurements = [
    {
      ref: 'scored',
      candidateRef: 'trial',
      callId: 'call',
      status: 'succeeded',
      coverage: 'complete',
      comparisonKey: 'task',
      startedAt: null,
      finishedAt: null,
      metrics: [
        {
          name: isHarness ? 'meanReward' : 'outputThroughput',
          unit: isHarness ? 'points' : 'tokens/s',
          definitionRef: 'definition',
          status: 'available',
          values: { value: 42 },
        },
      ],
    },
  ];
  const page = {
    isHarness,
    details,
    measurements,
    generated: 1,
    candidates: [
      { ref: 'trial', parentRef: 'base' },
      { ref: 'base', parentRef: null },
    ],
    candidateNames: [
      { ref: 'trial', name: 'Candidate 2' },
      { ref: 'base', name: 'Baseline' },
    ],
    evaluationNames: [
      {
        ref: 'scored',
        name: 'Evaluation 1',
        harness: isHarness ? { round: 'Round 1', variant: 'Composed' } : null,
        task: isHarness ? 'sample-task' : null,
      },
    ],
    delivery: finalResults(details.resultReferences, measurements),
  };
  return renderToStaticMarkup(
    createElement(
      ExperimentViewProvider,
      { page },
      createElement(Results, { id: 'experiment', status }),
    ),
  );
}

for (const isHarness of [true, false]) {
  const heading = isHarness ? 'Harness comparison' : 'Inference performance';
  test(
    heading + ' retains custom Policy output and links beyond the preview',
    () => {
      const prefix = isHarness ? '/deliveries/0' : '';
      const html = render(isHarness, {
        result: { text: '{"custom":"saved field"', truncated: true },
        resultReferences: [
          { kind: 'candidate', ref: 'trial', path: prefix + '/candidateRef' },
          {
            kind: 'measurement',
            ref: 'scored',
            path: prefix + '/measurementRef',
          },
          { kind: 'candidate', ref: 'base', path: '/audit/original' },
        ],
      });
      assert.ok(html.includes(heading));
      assert.equal(html.match(/Recorded output/g)?.length, 1);
      assert.match(html, /saved field/);
      assert.match(html, /preview is truncated/);
      assert.ok(html.includes(prefix + '/measurementRef'));
      assert.match(html, /view=measurements&amp;measurement=scored/);
      assert.match(html, /view=candidates&amp;candidate=trial/);
      assert.match(html, /view=candidates&amp;candidate=base/);
      assert.equal(html.match(/\/audit\/original/g)?.length, 1);
    },
  );
  test(
    heading + ' keeps recorded evaluations with missing or partial output',
    () => {
      const details = { result: null, resultReferences: [] };
      const pending = render(isHarness, details, 'running');
      assert.ok(pending.includes(heading));
      assert.match(pending, /No final result is recorded yet/);
      const partial = render(
        isHarness,
        {
          ...details,
          outputUnavailableReason: 'Stopped early',
          partialOutput: { text: 'partial field', truncated: false },
        },
        'degraded',
      );
      assert.ok(partial.includes(heading));
      assert.match(partial, /Stopped early/);
      assert.match(partial, /partial field/);
      assert.doesNotMatch(partial, /Recorded output/);
    },
  );
}
