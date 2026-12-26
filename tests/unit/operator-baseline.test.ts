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

import { useOperatorSdkTestEnvironment } from '../fixtures/operator-sdk/environment.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { parse, stringify } from 'yaml';
import { createRuntime } from '../../src/runtime/context.js';
import { object } from '../../src/shared/json.js';
import {
  prepareOperatorFixture,
  registerOperatorFixturePolicies,
} from '../fixtures/operator-sdk/setup.js';

useOperatorSdkTestEnvironment();

test('SDK baseline evaluates the unchanged source twice without any Agent binding and resumes without new effects', async (t) => {
  const fixture = await prepareOperatorFixture();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  const recipe = object(parse(await readFile(fixture.recipePath, 'utf8')));
  recipe.policy = {
    id: 'test.operator-evaluation',
    config: { caseIds: ['fixed'] },
  };
  const bindings = object(recipe.bindings);
  delete bindings.agent;
  delete bindings.proposer;
  await writeFile(fixture.recipePath, stringify(recipe));
  const runtime = await createRuntime({ rootDirectory: fixture.root });
  registerOperatorFixturePolicies(runtime.registry, fixture.root);
  t.after(() => runtime.dispose());
  await runtime.manager.run(fixture.recipePath, { id: 'baseline' });
  const experiment = await runtime.manager.get('baseline');
  assert.equal(experiment.status, 'succeeded');
  const output = object(experiment.output);
  assert.equal(output.stopReason, 'baseline-only');
  assert.equal(output.finalValidity, 'valid');
  assert.deepEqual(output.attempts, []);
  const measurements = await runtime.manager.facts.list('measurements');
  assert.equal(measurements.length, 2);
  const provenance = await Promise.all(
    measurements.map(async (measurement) =>
      object(
        await runtime.manager
          .artifactsFor('baseline')
          .readJson(String(object(measurement.provenance).artifactRef)),
      ),
    ),
  );
  assert.notEqual(provenance[0]!.runId, provenance[1]!.runId);
  assert.equal(provenance[0]!.sourceDigest, provenance[1]!.sourceDigest);
  const calls = await runtime.manager.facts.list('calls');
  assert.equal(calls.filter((c) => c.bindingId === 'evaluator').length, 2);
  assert.equal(
    calls.some((c) => c.bindingId === 'agent' || c.bindingId === 'proposer'),
    false,
  );
  const before = {
    calls,
    measurements: await runtime.manager.facts.list('measurements'),
    candidates: await runtime.manager.facts.list('candidates'),
    usage: experiment.usage,
    output,
  };
  await runtime.manager.run(fixture.recipePath, {
    id: 'baseline',
    resume: true,
  });
  assert.deepEqual(await runtime.manager.facts.list('calls'), before.calls);
  assert.deepEqual(
    await runtime.manager.facts.list('measurements'),
    before.measurements,
  );
  assert.deepEqual(
    await runtime.manager.facts.list('candidates'),
    before.candidates,
  );
  const resumed = await runtime.manager.get('baseline');
  assert.deepEqual(resumed.usage, before.usage);
  assert.deepEqual(resumed.output, before.output);
});
