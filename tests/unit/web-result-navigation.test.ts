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
import { route, parseRoute, viewRequest } from '../../web/app/routing.js';

test('an outgoing measurement view stops polling on navigation to Memory, another tab or another experiment', () => {
  const request = (hash: string) =>
    viewRequest('run', 'measurements', parseRoute(hash));
  const active = request(route('run', 'measurements', 'base'));
  assert.equal(active?.path, '/run/views/measurements?candidate=base');
  assert.equal(request(route(null, 'memory')), null);
  assert.equal(request(route('run', 'policy')), null);
  assert.equal(request(route('other', 'measurements')), null);
});

test('experiment routes normalize unknown views and existing Configuration links', () => {
  assert.equal(
    parseRoute('#experiment=example&view=configuration').view,
    'recipe',
  );
  assert.equal(parseRoute(route('example', 'recipe')).view, 'recipe');
  assert.equal(parseRoute('#experiment=example&view=unknown').view, 'overview');
});

test('browser filters and file selection round-trip without injecting extra routes or invalid offsets', () => {
  const state = {
    search: 'a b&?#',
    status: 'failed',
    offset: 50,
    scope: '["task","x/y"]',
    metric: '["quality","ratio"]',
    condition: 'different conditions',
    statistic: 'p95',
    display: 'values',
    content: 'changes',
    diffFile: 'skills/check/SKILL.md',
    point: '["measurement-7",null]',
    chartOffset: 20,
    fileSearch: 'README',
    file: 'a/b.md',
    directory: 'a',
    call: 'call /?&2',
  };
  const parsed = parseRoute(
    route('experiment', 'calls', 'candidate-1', 'artifact:ref', state),
  );
  for (const [key, value] of Object.entries(state))
    assert.equal(parsed[key as keyof typeof state], value);
  assert.equal(parsed.id, 'experiment');
  assert.equal(
    parseRoute(
      route(null, 'overview', undefined, undefined, { search: 'mock' }),
    ).search,
    'mock',
  );
  for (const value of ['-1', 'NaN', '1.5', '999999999999999999999'])
    assert.equal(parseRoute(`#experiment=x&offset=${value}`).offset, undefined);
});
