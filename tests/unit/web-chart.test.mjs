import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { HarnessAverage } from '../../web/features/experiments/charts/harness-average.tsx';

test('average chart preserves its accessible name, minimum width and scoped series color', () => {
  const html = renderToStaticMarkup(
    createElement(HarnessAverage, { evaluations: [] }),
  );
  assert.match(html, /role="group"/);
  assert.match(html, /aria-label="Average scores across all recorded rounds"/);
  assert.match(html, /min-width:420px/);
  assert.match(html, /--color-value:var\(--brand\)/);
  assert.doesNotMatch(html, /<style\b/);
});
