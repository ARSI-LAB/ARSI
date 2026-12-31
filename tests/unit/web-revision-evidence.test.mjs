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

test('Strategy proposals show business attempts only for activated revisions', () => {
  function render(status) {
    const record = {
      kind: 'attempt',
      status,
      strategyVersion: 'revision-one',
      strategyChanges: [],
      configChanges: [],
      continuation: [],
      executions: [
        {
          bindingId: 'evaluator',
          callId: 'evaluation',
          attemptId: 'visit',
          status: 'succeeded',
          used: [],
          delivered: true,
        },
      ],
      changedBindings: [],
    };
    return renderToStaticMarkup(
      createElement(RevisionEvidence, { id: 'test', record, records: [] }),
    );
  }
  assert.match(render('activated'), /Delivered · Use unconfirmed/);
  assert.doesNotMatch(render('rejected'), /evaluator/);
});
