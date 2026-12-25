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
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ItemResults } from '../../web/features/experiments/item-results.tsx';
import { MeasurementMetrics } from '../../web/features/experiments/measurement-metrics.tsx';
import {
  FindingFields,
  findingFromForm,
} from '../../web/features/memory/finding-fields.tsx';

test('Editing advice preserves multiline text conditions and their original line endings', () => {
  const item = {
    finding: 'Review',
    conditions: { scope: 'First\r\nSecond\rThird' },
  };
  const html = renderToStaticMarkup(
    React.createElement(FindingFields, { item, onChange() {} }),
  );
  assert.match(html, /<textarea[^>]*name="conditionValue"/);
  const form = new FormData();
  form.set('finding', item.finding);
  form.set('advice', 'Check the latest result.');
  form.set('conditionName', 'scope');
  form.set('conditionType', 'Text');
  form.set('conditionValue', 'First\nSecond\nThird');
  assert.deepEqual(findingFromForm(form, item).conditions, item.conditions);
  form.set('conditionValue', 'Changed\ncondition');
  assert.deepEqual(findingFromForm(form, item).conditions, {
    scope: 'Changed\ncondition',
  });
});

function item(status, coverage, value) {
  return {
    ref: 'measurement',
    candidateRef: 'candidate',
    callId: 'call',
    status,
    coverage,
    comparisonKey: null,
    startedAt: null,
    finishedAt: null,
    item: {
      id: status,
      subjectKind: 'task',
      subjectId: `benchmark/${status}`,
      parametersRef: null,
    },
    metrics: [
      {
        name: 'score',
        unit: 'ratio',
        description: '',
        definitionRef: 'definition',
        status: 'available',
        reason: null,
        values: { value },
      },
    ],
  };
}
const render = (records) =>
  renderToStaticMarkup(
    React.createElement(ItemResults, {
      measurementRef: 'measurement',
      records,
    }),
  );

test('item results preserve zero, individual failure status and incomplete coverage', () => {
  const html = render([
    item('succeeded', 'complete', 0),
    item('failed', 'partial', 0.98765),
    item('cancelled', 'none', 0.87654),
    item('unknown', 'none', 0.76543),
  ]);
  assert.match(html, />0<\/dd>/);
  for (const status of ['succeeded', 'failed', 'cancelled', 'unknown'])
    assert.ok(html.includes(`data-status="${status}"`));
  for (const coverage of ['complete', 'partial', 'none'])
    assert.ok(html.includes(`>${coverage}</dd>`));
  assert.equal((html.match(/No valid score recorded\./g) ?? []).length, 3);
  assert.doesNotMatch(html, /0\.98|0\.87|0\.76/);
  assert.match(html, /benchmark\/succeeded/);
  assert.match(html, /Item identifiers/);
});

test('item results exclude aggregate and other measurements and show missing evidence explicitly', () => {
  const record = item('succeeded', 'complete', 0.5);
  const records = [
    { ...record, item: null },
    { ...record, ref: 'other' },
  ];
  assert.match(render(records), /No item results recorded\./);
  assert.doesNotMatch(render(records), /Item identifiers/);
  assert.match(render([{ ...record, metrics: [] }]), /No metrics recorded\./);
});

test('metrics that share a display label retain their distinct recorded names', () => {
  const metric = item('succeeded', 'complete', 0).metrics[0];
  const renderMetrics = (metrics) =>
    renderToStaticMarkup(React.createElement(MeasurementMetrics, { metrics }));
  const html = renderMetrics([
    metric,
    { ...metric, name: 'reward.reward' },
    { ...metric, name: 'reward.overall' },
  ]);
  assert.match(html, /Score<span[^>]*> · score<\/span>/);
  assert.match(html, /Score<span[^>]*> · reward\.reward<\/span>/);
  assert.match(html, /Score<span[^>]*> · reward\.overall<\/span>/);
  assert.match(renderMetrics([metric]), /<dt>Score<\/dt>/);
});

test('a recorded unavailable metric exposes its reason without a numeric result', () => {
  const record = item('succeeded', 'complete', 0);
  record.metrics[0] = {
    ...record.metrics[0],
    status: 'unavailable',
    values: {},
    reason: 'Statistic missing',
  };
  const html = render([record]);
  assert.match(html, /Unavailable/);
  assert.match(html, /Statistic missing/);
  assert.doesNotMatch(html, />0<\/dd>/);
});

test('promoted single-workload metrics appear once while independent or different scores remain visible', () => {
  const work = {
    ...item('succeeded', 'complete', 0),
    comparisonKey: null,
  };
  work.item.subjectKind = 'workload-point';
  work.item.metricsPromoted = true;
  const aggregate = { ...work, item: null };
  const renderWithAggregate = (records) =>
    renderToStaticMarkup(
      React.createElement(ItemResults, {
        measurementRef: work.ref,
        records,
        aggregate,
      }),
    );
  assert.doesNotMatch(
    renderWithAggregate([work]),
    /class="measurement-metrics"/,
  );
  const changed = {
    ...work,
    metrics: [{ ...work.metrics[0], values: { value: 1 } }],
  };
  assert.match(renderWithAggregate([changed]), />1<\/dd>/);
  assert.match(
    renderWithAggregate([
      { ...work, item: { ...work.item, metricsPromoted: false } },
    ]),
    />0<\/dd>/,
  );
  assert.match(
    renderWithAggregate([
      work,
      { ...work, item: { ...work.item, id: 'second' } },
    ]),
    />0<\/dd>/,
  );
});
