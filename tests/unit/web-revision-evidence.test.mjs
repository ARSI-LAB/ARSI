import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RevisionEvidence } from '../../web/features/experiments/revision-evidence.js';

test('Revision evidence reserves unchanged flow for changes outside the Policy body', () => {
  function render(path) {
    const record = {
      kind: 'generated',
      hasStrategy: true,
      strategyChanges: [{ path, action: 'changed' }],
      configChanges: [],
      continuation: [],
      executions: [],
      changedBindings: [],
    };
    return renderToStaticMarkup(
      createElement(RevisionEvidence, { id: 'test', record, records: [] }),
    );
  }
  for (const path of ['policy.ts', 'steps/search', 'output']) {
    const html = render(path);
    assert.ok(html.includes(path));
    assert.doesNotMatch(html, /Policy flow unchanged/);
  }
  assert.match(render('reflection trigger'), /Policy flow unchanged/);
});
