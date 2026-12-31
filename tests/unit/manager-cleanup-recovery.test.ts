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
import { join } from 'node:path';
import { managerFixture } from '../helpers/manager-fixture.js';

test('definition publication failure releases startup ownership before any plugin calls', async () => {
  let executions = 0;
  const fixture = await managerFixture(async () => {
    executions++;
    return {};
  });
  const failure = new Error('definition storage unavailable');
  const write = fixture.manager
    .records('test')
    .write.bind(fixture.manager.records('test'));
  fixture.manager.records('test').write = async (kind, id, value) => {
    if (kind === 'definitions') throw failure;
    await write(kind, id, value);
  };
  try {
    await assert.rejects(fixture.run(), (error) => error === failure);
    await fixture.manager.dispose();
    assert.equal((await fixture.manager.get('test')).status, 'failed');
    assert.equal(
      (await fixture.manager.facts.read('cleanup', 'test')).status,
      'succeeded',
    );
    assert.deepEqual(await fixture.manager.facts.list('calls'), []);
    assert.deepEqual(await fixture.manager.facts.list('event-diagnostics'), []);
    assert.equal(executions, 0);
    const recipe = join(fixture.manager.rootDirectory, 'recipe.yaml');
    await assert.rejects(
      fixture.manager.run(recipe, { id: 'test' }),
      /Experiment already exists/,
    );
    fixture.manager.records('test').write = write;
    assert.equal(
      (await fixture.manager.run(recipe, { id: 'recovered' })).status,
      'succeeded',
    );
    assert.equal(executions, 1);
  } finally {
    fixture.manager.records('test').write = write;
    await fixture.dispose();
  }
});

test('dispose recovers a failed durable cleanup marker before attempting each disposer once', async () => {
  let disposals = 0;
  const fixture = await managerFixture(async () => ({}), {
    async disposeDriver() {
      disposals++;
    },
  });
  const write = fixture.manager
    .records('test')
    .write.bind(fixture.manager.records('test'));
  fixture.manager.records('test').write = async (kind, id, value) => {
    if (kind === 'cleanup') throw new Error('cleanup storage unavailable');
    await write(kind, id, value);
  };
  try {
    await assert.rejects(fixture.run(), /cleanup storage unavailable/);
    assert.equal(disposals, 0);
    await assert.rejects(fixture.manager.dispose(), /cleanup failed/i);
    assert.equal(disposals, 0);
    fixture.manager.records('test').write = write;
    await Promise.all([fixture.manager.dispose(), fixture.manager.dispose()]);
    assert.equal(disposals, 1);
    assert.equal(
      (await fixture.manager.facts.read('cleanup', 'test')).status,
      'succeeded',
    );
    await fixture.manager.dispose();
    assert.equal(disposals, 1);
    const recipe = join(fixture.manager.rootDirectory, 'recipe.yaml');
    assert.equal(
      (await fixture.manager.run(recipe, { id: 'test', resume: true })).status,
      'succeeded',
    );
    // A restarted Policy re-enters the driver in a new instance.
    assert.equal(disposals, 2);
    await fixture.manager.dispose();
    assert.equal(disposals, 2);
  } finally {
    fixture.manager.records('test').write = write;
    await fixture.dispose();
  }
});
