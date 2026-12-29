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

import { mkdir, writeFile, truncate, appendFile } from 'node:fs/promises';
import { FileArtifacts } from '../../src/runtime/storage/index.js';
import { join } from 'node:path';
import {
  defineContract,
  type OperationDefinition,
} from '../../src/contracts/index.js';
import { createServer } from '../../src/entries/web/server.js';
import { parseUpdates } from '../../web/api/observation-client.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  managerFixture,
  measurementFixture,
} from '../helpers/manager-fixture.js';
import { object, string, digest } from '../../src/shared/json.js';

test('Manager accepts plugin-private artifacts without global Schema registration', async () => {
  const fixture = await managerFixture(async (context) => {
    const measurement = await measurementFixture(context);
    measurement.evaluator = { pluginId: 'test.driver' };
    return { ref: await context.recordMeasurement(measurement) };
  });
  try {
    const result = await fixture.run();
    const measurement = await fixture.manager.facts.read(
      'measurements',
      string(object(result.output).ref),
    );
    const evaluator = object(measurement.evaluator);
    assert.equal(evaluator.pluginId, 'test.driver');
    assert.match(string(evaluator.implementationDigest), /^[a-f0-9]{64}$/);
    assert.equal(object(measurement.profile).schemaId, 'test.private/v1');
    assert.deepEqual(
      await fixture.manager
        .artifactsFor('test')
        .readJson(string(object(measurement.profile).artifactRef)),
      { privateValue: 'owned by plugin' },
    );
  } finally {
    await fixture.dispose();
  }
});

for (const failure of [
  'missing artifact',
  'invalid items',
  'invalid evidence',
  'invalid metric',
] as const) {
  test(`Manager rejects ${failure} without persisting a Measurement`, async () => {
    const fixture = await managerFixture(async (context) => {
      const measurement = await measurementFixture(context);
      if (failure === 'missing artifact')
        object(measurement.profile).artifactRef = `artifact:${'0'.repeat(64)}`;
      if (failure === 'invalid items')
        measurement.itemsRef = await context.artifacts.putJson({
          items: [{}],
        });
      if (failure === 'invalid evidence')
        measurement.evidenceIndexRef = await context.artifacts.putJson({
          entries: [{}],
        });
      if (failure === 'invalid metric') {
        object(object(measurement.metrics).score).definitionRef =
          await context.artifacts.putJson({ id: 'invalid' });
      }
      return { ref: await context.recordMeasurement(measurement) };
    });
    try {
      await assert.rejects(
        fixture.run(),
        failure === 'missing artifact'
          ? /ENOENT/
          : failure === 'invalid items'
            ? /Measurement items/
            : failure === 'invalid evidence'
              ? /Measurement evidence/
              : /metric definition/,
      );
      assert.deepEqual(await fixture.manager.facts.list('measurements'), []);
    } finally {
      await fixture.dispose();
    }
  });
}

test('Manager records a cloned frozen Measurement with normalized content identity', async () => {
  const fixture = await managerFixture(async (context) => {
    const measurement = await measurementFixture(context);
    measurement.evaluator = {
      pluginId: 'adapter.not-registered',
      implementationDigest: 'adapter-v1',
    };
    const before = structuredClone(measurement);
    const freeze = (value: unknown): void => {
      if (value && typeof value === 'object') {
        for (const child of Object.values(value)) freeze(child);
        Object.freeze(value);
      }
    };
    freeze(measurement);
    const first = await context.recordMeasurement(measurement);
    const second = await context.recordMeasurement(measurement);
    assert.equal(first, second);
    assert.deepEqual(measurement, before);
    const saved = await context.readMeasurement(first);
    const { ref: _ref, ...content } = saved;
    assert.equal(
      first,
      'measurement-' + digest({ attempt: context.idempotencyKey, content }),
    );
    assert.equal(object(saved.evaluator).pluginId, 'test.driver');
    return { ref: first };
  });
  try {
    await fixture.run();
    assert.equal((await fixture.manager.facts.list('measurements')).length, 1);
  } finally {
    await fixture.dispose();
  }
});

test('Manager rejects foreign Measurement ownership before normalization without mutating input', async () => {
  const fixture = await managerFixture(async (context) => {
    const measurement = await measurementFixture(context);
    measurement.experimentId = 'another-experiment';
    const before = structuredClone(measurement);
    await assert.rejects(context.recordMeasurement(measurement), /ownership/);
    assert.deepEqual(measurement, before);
    return {};
  });
  try {
    await fixture.run();
    assert.deepEqual(await fixture.manager.facts.list('measurements'), []);
  } finally {
    await fixture.dispose();
  }
});

test('Manager reads existing Measurement references without recomputing their identity', async () => {
  const fixture = await managerFixture(async (context) => {
    const measurement = await measurementFixture(context);
    measurement.ref = 'measurement-old-content-identity';
    await context.facts.write('measurements', measurement.ref, measurement);
    assert.deepEqual(
      await context.readMeasurement(measurement.ref),
      measurement,
    );
    return {};
  });
  try {
    await fixture.run();
  } finally {
    await fixture.dispose();
  }
});

async function retryEvaluator(t: test.TestContext, padding: number) {
  const password = 'fixture-credential-7314';
  const refs: string[] = [];
  const evaluator: OperationDefinition = {
    id: 'evaluator.fixture',
    contract: defineContract({
      id: 'contract.eval-fixture',
      input_schema: { type: 'object' },
      output_schema: { type: 'object' },
    }),
    configSchema: { type: 'object' },
    async create() {
      return {
        async execute(input, ctx) {
          const entry = await measurementFixture(ctx);
          entry.evaluator = { pluginId: 'evaluator.fixture' };
          entry.startedAt = entry.finishedAt = new Date(0).toISOString();
          const measurementRef = await ctx.recordMeasurement(entry);
          assert.equal(await ctx.recordMeasurement(entry), measurementRef);
          refs.push(measurementRef);
          if (refs.length === 1)
            throw Object.assign(
              new Error('Rejected ' + object(input).password),
              { measurementRef },
            );
          return { measurementRef };
        },
        async dispose() {},
      };
    },
  };
  const fixture = await managerFixture(
    (ctx) => ctx.invoke('eval', { password, pad: 'x'.repeat(padding) }),
    {
      plugins: [evaluator],
      bindings: { eval: { plugin: evaluator.id, config: {} } },
    },
  );
  t.after(fixture.dispose);
  const { manager } = fixture;
  await assert.rejects(fixture.run(), /Rejected/);
  const queries = manager.observations;
  const callId = (await queries.calls('test')).items.find(
    (c) => c.bindingId === 'eval',
  )!.callId;
  const resume = () =>
    manager.run(join(manager.rootDirectory, 'recipe.yaml'), {
      id: 'test',
      resume: true,
    });
  return { manager, queries, callId, refs, resume, password };
}

for (const padding of [0, 5000]) {
  test(`nested call secrets stay out of error summaries before and after resume (padding ${padding})`, async (t) => {
    const { manager, callId, resume, password } = await retryEvaluator(
      t,
      padding,
    );
    const server = await createServer(
      { manager, registry: manager.options.registry },
      { publicReadOnly: true },
    );
    t.after(() => server.close());
    const attempts = '/test/calls/' + callId + '/attempts';
    const check = async () => {
      for (const path of [
        '',
        '/test',
        '/test/snapshot',
        '/test/changes?after=0',
        '/test/calls',
        attempts,
        attempts + '/' + callId,
      ]) {
        const res = await server.inject('/api/observation/experiments' + path);
        assert.equal(res.statusCode, 200);
        assert.ok(
          !res.body.includes(password),
          'Leaked secret in ' + (path || 'catalog'),
        );
        if (path.startsWith(attempts)) assert.match(res.body, /Rejected/);
      }
    };
    await check();
    await resume();
    await check();
  });
}

test('each evaluator attempt owns only its published measurements across all query projections', async (t) => {
  const { queries, callId, refs, resume } = await retryEvaluator(t, 0);
  const first = await queries.snapshot('test');
  await resume();
  const nextCall = (await queries.calls('test')).items.find(
    (row) => row.bindingId === 'eval' && row.callId !== callId,
  );
  assert.ok(nextCall);
  const attempts = [
    ...(await queries.attempts('test', callId)),
    ...(await queries.attempts('test', nextCall.callId)),
  ];
  assert.deepEqual(
    attempts.map((a) => a.status),
    ['failed', 'succeeded'],
  );
  const { measurements } = parseUpdates(await queries.snapshot('test'));
  assert.equal(measurements.length, 2);
  assert.notEqual(refs[0], refs[1]);
  const delta = parseUpdates(await queries.changes('test', first.seq!));
  assert.deepEqual(
    delta.measurements.map((m) => m.attemptId),
    [attempts[1].attemptId],
  );
  const list = (await queries.measurements('test')).items;
  for (const [i, attempt] of attempts.entries()) {
    const ref = refs[i];
    assert.deepEqual(
      measurements
        .filter((m) => m.attemptId === attempt.attemptId)
        .map((m) => m.ref),
      [ref],
    );
    assert.equal(list.find((m) => m.ref === ref)?.attemptId, attempt.attemptId);
    assert.equal(
      (await queries.measurement('test', ref)).attemptId,
      attempt.attemptId,
    );
    assert.equal(
      (await queries.metricRecords('test', 0, 10, ref)).items[0].attemptId,
      attempt.attemptId,
    );
  }
});

for (const field of [
  'candidate',
  'diagnostics',
  'metric source',
  'evidence',
] as const) {
  test('reject a sibling-only artifact reference in ' + field, async (t) => {
    const fixture = await managerFixture(async (context) => {
      const foreign = await fixture.manager
        .artifactsFor('sibling')
        .putJson({ foreign: true });
      if (field === 'candidate')
        return { ref: await context.recordCandidate(foreign, null) };
      const measurement = await measurementFixture(context);
      if (field === 'diagnostics') measurement.diagnosticsRef = foreign;
      if (field === 'metric source')
        object(object(object(measurement.metrics).score).source).artifactRef =
          foreign;
      if (field === 'evidence') {
        const index = object(
          await context.artifacts.readJson(
            string(measurement.evidenceIndexRef),
          ),
        );
        assert.ok(Array.isArray(index.entries));
        object(index.entries[0]).artifactRef = foreign;
        measurement.evidenceIndexRef = await context.artifacts.putJson(index);
      }
      return { ref: await context.recordMeasurement(measurement) };
    });
    t.after(fixture.dispose);
    await assert.rejects(fixture.run(), /ENOENT/);
    assert.equal(
      (await fixture.manager.records('test').list('measurements')).length,
      0,
    );
    assert.equal(
      (await fixture.manager.records('test').list('candidates')).length,
      1,
    );
  });
}

test('Manager publishes streamed candidate and measurement payloads without parsing the archive and rejects corruption', async () => {
  const fixture = await managerFixture(async (ctx) => {
    const store = ctx.artifacts;
    assert.ok(store instanceof FileArtifacts);
    const input = join(ctx.directory, 'input');
    await mkdir(input, { recursive: true });
    const file = join(input, 'payload');
    await writeFile(file, '');
    await truncate(file, 9 * 1024 * 1024);
    const { treeRef } = await store.captureIndexed(input);
    const measurement = await measurementFixture(ctx);
    const index = object(
      await store.readJson(string(measurement.evidenceIndexRef)),
    );
    assert.ok(Array.isArray(index.entries));
    object(index.entries[0]).artifactRef = treeRef;
    measurement.evidenceIndexRef = await store.putJson(index);
    const read = store.readJson.bind(store);
    store.readJson = async (ref, limit) => {
      assert.notEqual(ref, treeRef);
      return read(ref, limit);
    };
    try {
      const candidate = await ctx.recordCandidate(treeRef, null);
      const ref = await ctx.recordMeasurement(measurement);
      assert.equal((await ctx.readCandidate(candidate)).artifactRef, treeRef);
      assert.equal(
        (await ctx.readMeasurement(ref)).evidenceIndexRef,
        measurement.evidenceIndexRef,
      );
      await appendFile(join(store.directory, treeRef.slice(9) + '.json'), ' ');
      await assert.rejects(
        ctx.recordCandidate(treeRef, null),
        /digest mismatch/,
      );
      await assert.rejects(
        ctx.recordMeasurement(measurement),
        /digest mismatch/,
      );
    } finally {
      store.readJson = read;
    }
    return {};
  });
  try {
    await fixture.run();
  } finally {
    await fixture.dispose();
  }
});
