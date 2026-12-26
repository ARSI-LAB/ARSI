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

import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MeasurementDiagnostics } from '../../web/features/experiments/measurement-diagnostics.tsx';

import { MeasurementReport } from '../../web/features/experiments/aisbench-report.tsx';
import { DegradedResult } from '../../web/features/experiments/results.tsx';

test('the results view identifies the missing final output and displays recorded partial evidence', () => {
  const render = (partialOutput) =>
    renderToStaticMarkup(
      React.createElement(DegradedResult, {
        outputUnavailableReason: 'steps/ask exhausted its format retries',
        partialOutput,
      }),
    );
  const html = render({ text: '{"candidate":"retained"}', truncated: false });
  assert.match(html, /Final result unavailable/);
  assert.match(html, /steps\/ask exhausted its format retries/);
  assert.match(html, /aria-label="Partial result"/);
  assert.match(html, /retained/);
  assert.doesNotMatch(render(null), /Partial result/);
});

test('only AISBench measurements start a native report request in detail view', () => {
  const render = (profileSchemaId) =>
    renderToStaticMarkup(
      React.createElement(MeasurementReport, {
        id: 'run',
        measurement: {
          ref: 'm',
          status: 'succeeded',
          metrics: [],
          profileSchemaId,
        },
      }),
    );
  assert.match(render('measurement.aisbench/v1'), /Loading recorded facts/);
  for (const profile of [null, 'measurement.agentx/v1']) {
    const html = render(profile);
    assert.doesNotMatch(html, /Loading recorded facts|AISBench/);
    assert.match(html, /ARSI aggregate metrics/);
  }
});

test('saved diagnostics are optional and only loaded after opening the evaluation evidence', () => {
  const render = (diagnosticsRef) =>
    renderToStaticMarkup(
      React.createElement(MeasurementDiagnostics, {
        id: 'run',
        diagnosticsRef,
      }),
    );
  assert.equal(render(undefined), '');
  assert.equal(render(null), '');
  const html = render('artifact:' + 'a'.repeat(64));
  assert.match(html, /Recorded evaluation diagnostics/);
  assert.match(html, /linked call may have been retried/);
  assert.doesNotMatch(html, /text preview|code-content/);
});
