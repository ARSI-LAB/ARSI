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
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRuntime, Recipe } from 'arsi';
const root = fileURLToPath(new URL('.', import.meta.url));
const runtime = await createRuntime({
  rootDirectory: root,
  directory: resolve(root, '.rsi'),
  pluginDirectories: [resolve(root, 'extension')],
});
try {
  const path = resolve(root, 'recipe.yaml');
  await Recipe.load(path, runtime.registry);
  const id = 'skill-' + Date.now();
  const result = await runtime.manager.run(path, { id });
  assert.equal(result.status, 'succeeded');
  const record = await runtime.manager.get(id);
  const measurements = (
    await runtime.manager.facts.list('measurements')
  ).filter((m) => m.experimentId === id);
  assert.deepEqual(
    measurements.map((m) => m.metrics.checkPhrase.value.value).sort(),
    [0, 1],
  );
  const selected = await runtime.manager.facts.read(
    'measurements',
    record.output.measurementRef,
  );
  assert.equal(selected.candidateRef, record.output.candidateRef);
  assert.equal(selected.metrics.checkPhrase.value.value, 1);
  const candidates = (await runtime.manager.facts.list('candidates')).filter(
    (c) => c.experimentId === id,
  );
  assert.equal(candidates.length, 2);
  assert.ok(candidates.some((c) => c.parentRef === null));
  const instances = (await runtime.manager.facts.list('instances')).filter(
    (i) => i.experimentId === id,
  );
  assert.equal(instances.length, 2);
  assert.ok(instances.every((i) => i.status === 'released'));
  const resumed = await runtime.manager.run(path, { id, resume: true });
  assert.equal(resumed.status, 'succeeded');
  assert.equal(
    (await runtime.manager.facts.list('measurements')).filter(
      (m) => m.experimentId === id,
    ).length,
    2,
  );
  console.log(
    JSON.stringify({
      id,
      status: record.status,
      scores: [0, 1],
      candidates: candidates.length,
      releasedInstances: instances.length,
      successfulResumeDidNotReplay: true,
    }),
  );
} finally {
  await runtime.dispose();
}
