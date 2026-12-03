import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MeasurementDiagnostics } from '../../web/features/experiments/measurement-diagnostics.tsx';

import { MeasurementReport } from '../../web/features/experiments/aisbench-report.tsx';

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
