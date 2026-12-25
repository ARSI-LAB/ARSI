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
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { createRuntime } from '../../src/runtime/context.js';
import { object } from '../../src/shared/json.js';
import {
  prepareFixtureProfiler,
  prepareOperatorFixture,
  registerOperatorFixturePolicies,
} from '../fixtures/operator-sdk/setup.js';

useOperatorSdkTestEnvironment();

async function prepare(
  unavailable = false,
  collection = 'PipeTimeline,Default',
  ascendc = false,
) {
  const fixture = await prepareOperatorFixture();
  const recipe = object(parse(await readFile(fixture.recipePath, 'utf8')));
  if (ascendc) object(object(recipe.application).config).format = 'ascendc';
  recipe.policy = {
    id: 'test.operator-diagnostic',
    config: { caseIds: ['fixed'] },
  };
  const bindings = object(recipe.bindings);
  delete bindings.agent;
  delete bindings.proposer;
  const evaluator = object(object(bindings.evaluator).config);
  const kernel = object(object(evaluator.benchmark).config);
  kernel.profiling = {
    enabled: false,
    cacheEnabled: false,
    warmup: 25,
    collection,
    msprofBin: await prepareFixtureProfiler(fixture.root),
    maxAttempts: 1,
    attemptTimeoutSeconds: 10,
  };
  if (unavailable) {
    const source = join(fixture.root, 'example/baseline/input.py');
    await writeFile(
      source,
      (await readFile(source, 'utf8')) + '\n# fixture:profile-unavailable\n',
    );
  }
  await writeFile(fixture.recipePath, stringify(recipe));
  return fixture;
}

for (const [collection, unavailable] of [
  ['PipeTimeline,Default', false],
  ['PipeTimeline,Default', true],
  ['Default', false],
  ['Default', true],
] as const) {
  const description = `diagnostic precheck evaluates once then profiles once and resumes without calls (${collection}, ${unavailable ? 'unavailable' : 'completed'})`;
  test(description, async (t) => {
    const fixture = await prepare(unavailable, collection);
    t.after(() => rm(fixture.root, { recursive: true, force: true }));
    const runtime = await createRuntime({ rootDirectory: fixture.root });
    registerOperatorFixturePolicies(runtime.registry, fixture.root);
    t.after(() => runtime.dispose());
    await runtime.manager.run(fixture.recipePath, { id: 'diagnostic' });
    const experiment = await runtime.manager.get('diagnostic');
    assert.equal(experiment.status, 'succeeded');
    const output = object(experiment.output);
    assert.equal(output.stopReason, 'diagnostic-only');
    assert.equal(
      output.collectionStatus,
      unavailable ? 'unavailable' : 'completed',
    );
    assert.equal(output.finalValidity, 'not-run');
    assert.equal(output.finalMeasurementRef, null);
    const measurements = await runtime.manager.facts.list('measurements');
    assert.equal(measurements.length, 2);
    const diagnostic = measurements.find(
      (m) => m.ref === output.diagnosticMeasurementRef,
    );
    assert.ok(diagnostic);
    assert.deepEqual(diagnostic.metrics, {});
    const details = object(
      await runtime.manager
        .artifactsFor('diagnostic')
        .readJson(object(diagnostic.profile).artifactRef as string),
    );
    const profile = object(details.profile);
    const metadata = object(profile.metadata);
    assert.equal(metadata.collection, collection);
    if (!unavailable) {
      assert.equal(
        object(metadata.trace).status,
        collection === 'Default' ? 'unavailable' : 'available',
      );
      assert.ok(Array.isArray(profile.artifacts));
      assert.equal(
        profile.artifacts.some(
          (path) => typeof path === 'string' && path.endsWith('trace.json'),
        ),
        collection !== 'Default',
      );
    }
    const calls = await runtime.manager.facts.list('calls');
    const deviceCalls = calls.filter((c) => c.bindingId === 'evaluator');
    assert.deepEqual(deviceCalls.map((c) => object(c.input).action).sort(), [
      'evaluate',
      'profile',
    ]);
    const profileCall = deviceCalls.find(
      (c) => object(c.input).action === 'profile',
    );
    assert.ok(profileCall);
    assert.equal(
      object(profileCall.input).assessmentMeasurementRef,
      output.bestMeasurementRef,
    );
    assert.equal(
      calls.some((c) => ['agent', 'proposer'].includes(String(c.bindingId))),
      false,
    );
    assert.equal(object(experiment.usage).evaluationRuns, 2);
    await runtime.manager.run(fixture.recipePath, {
      id: 'diagnostic',
      resume: true,
    });
    assert.deepEqual(await runtime.manager.facts.list('calls'), calls);
    assert.deepEqual(
      await runtime.manager.facts.list('measurements'),
      measurements,
    );
    assert.deepEqual(
      (await runtime.manager.get('diagnostic')).usage,
      experiment.usage,
    );
  });
}

test('Ascend C independently profiles the linked assessment hotspot', async (t) => {
  const fixture = await prepare(false, 'Default', true);
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  const runtime = await createRuntime({ rootDirectory: fixture.root });
  t.after(() => runtime.dispose());
  registerOperatorFixturePolicies(runtime.registry, fixture.root);
  await runtime.manager.run(fixture.recipePath, { id: 'ascendc' });
  const experiment = await runtime.manager.get('ascendc');
  assert.equal(experiment.status, 'succeeded');
  const measurements = await runtime.manager.facts.list('measurements');
  const details = await Promise.all(
    measurements.map(async (m) =>
      object(
        await runtime.manager
          .artifactsFor('ascendc')
          .readJson(String(object(m.profile).artifactRef)),
      ),
    ),
  );
  const assessment = details.find((d) => d.operation === 'evaluate');
  const diagnostic = details.find((d) => d.operation === 'profile');
  assert.match(
    String(object(assessment?.hotspots).candidateTreeSha256),
    /^[a-f0-9]{64}$/u,
  );
  assert.deepEqual(object(assessment?.hotspots).kernels, [
    { name: 'TEST-FIXTURE', launchCount: 20, durationUs: 200000, share: 1 },
  ]);
  assert.deepEqual(
    object(object(diagnostic?.profile).metadata).assessedHotspots,
    assessment?.hotspots,
  );
});
