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
import { mkdtemp, rm, readFile, cp, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createServer } from '../../src/entries/web/server.js';
import { ExperimentStore } from '../../src/runtime/storage/experiments.js';
import {
  parseView,
  parseExperiments,
  parseOverview,
  preview,
} from '../../web/api/observation-client.js';
import { ExperimentAnalysis } from '../../src/entries/web/analysis/experiment.js';
import { ObservationQueries } from '../../src/runtime/services/observation.js';
import { finalResults } from '../../src/entries/web/analysis/final-results.js';

const experiment = {
  id: 'run',
  status: 'running',
  recipeId: 'query',
  recipe: { policy: { id: 'policy.custom', config: {} } },
};
const call = {
  experimentId: 'run',
  callId: 'work',
  bindingId: 'proposal',
  pluginId: 'proposer.custom',
  status: 'running',
  path: 'steps/loop/0/propose',
};

test('an offline Dashboard filters before pagination, keeps selected context and needs no plugins or model', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'arsi-dashboard-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new ExperimentStore(directory);
  const files = store.forExperiment('run');
  await files.write('experiments', 'run', experiment);
  const artifactRef = await files.artifacts.putJson({
    data: 'unrelated artifact body',
  });
  await files.write('candidates', 'baseline', {
    experimentId: 'run',
    ref: 'baseline',
    artifactRef,
  });
  for (let i = 0; i < 52; i++) {
    const callId = 'call-' + String(i).padStart(2, '0');
    await files.write('calls', callId, {
      ...call,
      callId,
      path: 'steps/loop/' + i + '/validate',
      input: { note: 'unrelated invocation input' },
    });
  }
  await files.write('calls', 'agent', {
    ...call,
    callId: 'agent',
    parentCallId: 'call-51',
    contractId: 'contract.agent',
    pluginId: 'agent.custom',
  });
  const headPath = join(files.directory, 'head.json');
  const before = await readFile(headPath, 'utf8');
  const server = await createServer({
    directory,
    openRuntime: async () => {
      throw new Error('Unexpected Runtime activation');
    },
  });
  t.after(() => server.close());
  const path = '/api/observation/experiments/run/views/';
  const read = async (query: string) => {
    const response = await server.inject(path + query);
    assert.equal(response.statusCode, 200, response.body);
    assert.ok(!response.body.includes('unrelated invocation input'));
    assert.ok(!response.body.includes('unrelated artifact body'));
    return parseView(response.json());
  };
  const first = await read('calls');
  assert.equal(first.total, 52);
  assert.equal(first.calls.length, 50);
  assert.equal(first.nextOffset, 50);
  assert.equal(first.candidates.length, 0);
  assert.deepEqual((await read('calls?offset=50')).visible, [
    'call-50',
    'call-51',
  ]);
  const selected = await read('calls?search=call-51');
  assert.deepEqual(selected.visible, ['call-51']);
  assert.deepEqual(selected.calls.map((row) => row.callId).sort(), [
    'agent',
    'call-51',
  ]);
  const candidate = await read('candidates');
  assert.equal(candidate.calls.length, 0);
  assert.deepEqual(candidate.delivery.candidates, []);
  assert.deepEqual((await read('measurements')).visible, []);
  assert.equal((await read('overview')).calls.length, 0);
  assert.equal((await read('results')).isHarness, false);
  assert.equal((await server.inject(path + 'unknown')).statusCode, 400);
  assert.equal((await server.inject(path + 'calls?offset=-1')).statusCode, 400);
  assert.equal(await readFile(headPath, 'utf8'), before);
  await files.write('calls', 'new-call', { ...call, callId: 'new-call' });
  assert.equal((await read('calls')).total, 53);
  await store.forExperiment('other').write('experiments', 'other', {
    ...experiment,
    id: 'other',
    recipeId: 'another',
  });
  const list = await server.inject(
    '/api/observation/experiments?search=query&limit=1',
  );
  const result = parseExperiments(list.json());
  assert.equal(result.total, 1);
  assert.equal(result.items[0].id, 'run');
  for (const [term, total] of [
    ['running', 0],
    ['unconfirmed', 2],
  ] as const) {
    const list = parseExperiments(
      (
        await server.inject('/api/observation/experiments?search=' + term)
      ).json(),
    );
    assert.equal(list.total, total);
    assert.ok(list.items.every((entry) => entry.status === term));
  }
});

test('offline views keep official validation separate from Policy delivery and retain revision and Memory evidence', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'arsi-dashboard-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const files = new ExperimentStore(directory).forExperiment('run');
  const validation = {
    score: 0.8,
    testScore: null,
    adoptionCount: 2,
    pendingValidations: 1,
  };
  const memory = {
    library: 'training',
    sessionId: 'round-4',
    version: 'f'.repeat(64),
  };
  await files.write('experiments', 'run', {
    ...experiment,
    reflectionEnabled: true,
    evolution: { memoryLibrary: memory.library },
    official: { ...validation, incumbentRef: 'adopted' },
  });
  await files.write('candidates', 'adopted', {
    experimentId: 'run',
    ref: 'adopted',
  });
  await files.write('calls', 'work', {
    ...call,
    revisionRef: 'active',
    policyRevisionRef: 'started',
    metadata: {
      memory,
      memoryQueries: [
        { name: 'session_index', status: 'succeeded', input: {}, bytes: 32 },
      ],
    },
  });
  const server = await createServer(
    {
      directory,
      openRuntime: async () => {
        throw new Error('Unexpected Runtime activation');
      },
    },
    { publicReadOnly: true },
  );
  t.after(() => server.close());
  const root = '/api/observation/experiments/run';
  const get = async (url: string) => {
    const response = await server.inject(url);
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  };
  const overview = parseOverview(await get(root));
  assert.deepEqual(overview.official, validation);
  assert.equal(overview.reflectionEnabled, true);
  assert.equal(overview.memoryLibrary, memory.library);
  assert.equal(
    (await get(root + '/adaptive')).official.incumbentRef,
    'adopted',
  );
  assert.deepEqual(
    parseView(await get(root + '/views/results')).delivery.candidates,
    [],
  );
  const [row] = parseView(await get(root + '/views/calls')).calls;
  assert.equal(row?.revisionRef, 'active');
  assert.equal(row?.policyRevisionRef, 'started');
  assert.deepEqual(row?.memory, memory);
  const library = await get('/api/memory?library=training');
  assert.equal(library.library, memory.library);
  assert.equal(library.writable, false);
  assert.equal(
    (await server.inject({ method: 'POST', url: '/api/memory' })).statusCode,
    405,
  );
});

test('analysis uses committed deltas, reloads a restored journal and retries missing results', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'arsi-restore-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new ExperimentStore(directory);
  const files = store.forExperiment('run');
  await files.write('experiments', 'run', experiment);
  const backup = join(directory, 'backup');
  await cp(files.directory, backup, { recursive: true });
  const source = new ObservationQueries(
    store,
    (id) => store.forExperiment(id).artifacts,
  );
  const snapshots = t.mock.method(source, 'snapshot');
  const changes = t.mock.method(source, 'changes');
  const analysis = new ExperimentAnalysis(source);
  const before = await analysis.read('run', false);
  assert.equal(await analysis.read('run', false), before);
  assert.equal(snapshots.mock.callCount(), 1);
  await files.write('calls', 'work', call);
  assert.equal((await analysis.read('run', false)).records.calls.total, 1);
  assert.equal(changes.mock.callCount(), 1);
  await rm(files.directory, { recursive: true });
  await rename(backup, files.directory);
  assert.equal((await analysis.read('run', false)).records.calls.total, 0);
  assert.equal(snapshots.mock.callCount(), 2);
  const restored = new ExperimentStore(directory).forExperiment('run');
  await restored.write('experiments', 'run', {
    ...experiment,
    status: 'succeeded',
    output: { done: true },
  });
  const result = join(files.directory, 'result.json');
  await rename(result, result + '.saved');
  const incomplete = await analysis.read('run', false);
  assert.ok(incomplete.warning);
  assert.equal(incomplete.details, undefined);
  await rename(result + '.saved', result);
  const complete = await analysis.read('run', false);
  assert.equal(complete.warning, undefined);
  assert.ok(complete.details?.result);
});

test('baseline and search history alone do not establish a delivery', () => {
  assert.deepEqual(
    finalResults(
      [
        { kind: 'candidate', path: '/baseline', ref: 'base' },
        {
          kind: 'measurement',
          path: '/history/0/measurementRef',
          ref: 'highest',
        },
      ],
      [],
    ),
    { candidates: [], measurementRefs: [], missingMeasurements: [] },
  );
});

async function workspace(t: test.TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'arsi-views-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new ExperimentStore(directory);
  const files = store.forExperiment('run');
  const source = new ObservationQueries(store, files.artifacts, directory);
  await files.write('experiments', 'run', experiment);
  await files.write('calls', 'work', call);
  const artifactRef = await files.artifacts.putJson({ name: 'snapshot' });
  await files.write('candidates', 'base', {
    ref: 'base',
    experimentId: 'run',
    artifactRef,
  });
  const definitionRef = await files.artifacts.putJson({
    unit: 'points',
    description: 'score',
  });
  const metric = {
    definitionRef,
    status: 'available',
    value: { kind: 'scalar', value: 1 },
  };
  async function record(ref: string, count: number, broken = false) {
    const itemsRef = await files.artifacts.putJson(
      broken
        ? { invalid: true }
        : {
            schemaVersion: 'rsi.measurement-items/v1',
            items: Array.from({ length: count }, (_, i) => ({
              id: 'test-' + i,
              subject: { kind: 'task', id: 'test-task', parameters: null },
              status: 'succeeded',
              coverage: 'complete',
              comparisonKey: 'same',
              metrics: {
                score: { ...metric, source: { artifactRef, pointer: '' } },
              },
              evaluation: null,
              evidenceIndexRef: 'evidence',
              details: {
                schemaId: 'custom/v1',
                schemaDigest: 'a'.repeat(64),
                artifactRef: 'details',
              },
            })),
          },
    );
    await files.recordMeasurement(
      {
        ref,
        experimentId: 'run',
        candidateRef: 'base',
        callId: 'work',
        status: 'succeeded',
        coverage: 'complete',
        metrics: { score: metric },
        itemsRef,
      },
      count,
    );
    return itemsRef;
  }
  return { directory, files, source, record };
}
test('candidate scores follow the delivered evaluation even after a later measurement', async (t) => {
  const { files, source } = await workspace(t);
  const artifactRef = await files.artifacts.putJson({ name: 'trial' });
  await files.write('candidates', 'trial', {
    ref: 'trial',
    experimentId: 'run',
    parentRef: 'base',
    artifactRef,
  });
  const definitionRef = await files.artifacts.putJson({
    unit: 'points',
    description: 'score',
  });
  for (const [ref, candidateRef, value] of [
    ['initial', 'base', 0.4],
    ['selected', 'trial', 0.9],
    ['subsequent', 'trial', 0.3],
  ] as const) {
    await files.recordMeasurement(
      {
        ref,
        candidateRef,
        experimentId: 'run',
        callId: 'work',
        status: 'succeeded',
        comparisonKey: 'same',
        coverage: 'complete',
        metrics: {
          score: {
            definitionRef,
            status: 'available',
            value: { kind: 'scalar', value },
          },
        },
      },
      0,
    );
  }
  await files.write('experiments', 'run', {
    ...experiment,
    status: 'succeeded',
    output: { candidateRef: 'trial', measurementRef: 'selected' },
  });
  const analysis = new ExperimentAnalysis(source);
  const candidates = parseView(await analysis.view('run', 'candidates', {}));
  const results = parseView(await analysis.view('run', 'results', {}));
  const trial = candidates.candidateNames.find((row) => row.ref === 'trial')!;
  assert.deepEqual(results.delivery.measurementRefs, ['selected']);
  assert.equal(trial.score, 0.9);
  assert.equal(trial.scoreRef, results.delivery.measurementRefs[0]);
  assert.equal(
    candidates.candidateNames.find((row) => row.ref === 'base')?.score,
    0.4,
  );
  assert.ok(results.measurements.some((row) => row.ref === 'subsequent'));
});

test('public views redact paths beyond the preview and isolate a corrupt result from metadata, configuration and evidence', async (t) => {
  const { directory, files, record } = await workspace(t);
  await record('score', 1);
  const known = 'private-fixture/known~value';
  const embedded = 'payload-fixture-value';
  const server = await createServer(
    {
      directory,
      openRuntime: async () => {
        throw new Error('Offline');
      },
    },
    { publicReadOnly: true },
  );
  t.after(() => server.close());
  const root = '/api/observation/experiments/run';
  const get = async (path: string) => {
    const res = await server.inject(root + path);
    assert.equal(res.statusCode, 200, res.body);
    assert.ok(
      !res.body.includes('private-fixture') && !res.body.includes(embedded),
    );
    return res.json();
  };
  await files.write('experiments', 'run', {
    ...experiment,
    status: 'succeeded',
    recipe: { ...experiment.recipe, config: { apiKey: known } },
    output: {
      [known]: { measurement: 'score' },
      padding: 'x'.repeat(40000),
      password: embedded,
      [embedded]: { candidate: 'base' },
      candidateRef: 'base',
      measurementRef: 'score',
      status: 'no-feasible-configuration',
    },
  });
  const page = parseView(await get('/views/results'));
  assert.ok(page.details?.result?.truncated);
  assert.equal(page.details?.resultReferences.length, 4);
  assert.ok(page.delivery.noFeasible);
  assert.deepEqual(page.delivery.candidates, []);
  assert.deepEqual(
    parseView(await get('/views/candidates')).delivery,
    page.delivery,
  );
  await writeFile(join(files.directory, 'result.json'), '{');
  assert.equal(parseOverview(await get('')).status, 'succeeded');
  assert.match(preview(await get('/configuration'))!.text, /policy.custom/);
  // Open a cold viewer so a previously cached response cannot mask damage.
  const cold = await createServer(
    {
      directory,
      openRuntime: async () => {
        throw new Error('Offline');
      },
    },
    { publicReadOnly: true },
  );
  t.after(() => cold.close());
  const base = await files.read('candidates', 'base');
  const orphan = await files.artifacts.putJson({ unlinked: true });
  const path = root + '/artifacts/';
  assert.equal(
    (await cold.inject(path + encodeURIComponent(String(base.artifactRef))))
      .statusCode,
    200,
  );
  assert.equal(
    (await cold.inject(path + encodeURIComponent(orphan))).statusCode,
    404,
  );
  const details = await cold.inject(root + '/details');
  assert.equal(details.statusCode, 400);
  assert.match(details.body, /Invalid JSON/);
  for (const view of ['calls', 'measurements', 'candidates'] as const) {
    const result = parseView(
      (await cold.inject(root + '/views/' + view)).json(),
    );
    assert.equal(result[view].length, 1);
    assert.match(result.warning!, /result is unavailable/);
  }
});
test('immutable item files are read once, task labels are independent of navigation and damaged items preserve aggregates', async (t) => {
  const { source, files, record } = await workspace(t);
  const itemsRef = await record('first', 260);
  await files.write('experiments', 'run', {
    ...experiment,
    status: 'succeeded',
    output: { candidateRef: 'base', measurementRef: 'first' },
  });
  const reads = t.mock.method(files.artifacts, 'readJson');
  const count = () =>
    reads.mock.calls.filter((c) => c.arguments[0] === itemsRef).length;
  const analysis = new ExperimentAnalysis(source);
  const results = () => analysis.view('run', 'results', {});
  const overview = () => analysis.view('run', 'overview', {});
  const before = await results();
  assert.equal(before.evaluationNames[0].task, 'test-task');
  assert.equal((await overview()).metrics?.length, 261);
  assert.deepEqual((await results()).evaluationNames, before.evaluationNames);
  assert.equal(count(), 1);
  const resultReads = t.mock.method(source, 'savedResult');
  await files.write('budgets', 'run', { operations: 2 });
  assert.equal((await overview()).metrics?.length, 261);
  assert.equal(count(), 1);
  assert.equal(resultReads.mock.callCount(), 0);
  await record('second', 2, true);
  const partial = await overview();
  assert.match(partial.warning!, /unavailable/);
  assert.equal(partial.metrics?.length, 262);
  assert.equal(count(), 1);
  assert.ok(partial.metrics?.some((m) => m.ref === 'second' && !m.item));
});
test('continuous writes keep the previous verified chart and result until a consistent refresh succeeds', async (t) => {
  const { source, files, record } = await workspace(t);
  await record('first', 1);
  await files.write('experiments', 'run', {
    ...experiment,
    status: 'succeeded',
    output: { candidateRef: 'base', measurementRef: 'first' },
  });
  const analysis = new ExperimentAnalysis(source);
  const read = () => analysis.view('run', 'overview', {});
  const stable = await read();
  let operations = 1;
  await files.write('calls', 'new-call', { ...call, callId: 'new-call' });
  const saved = source.savedResult.bind(source);
  const race = t.mock.method(source, 'savedResult', async (id: string) => {
    const data = await saved(id);
    await files.write('budgets', 'run', { operations: ++operations });
    return data;
  });
  const during = await read();
  assert.match(during.warning!, /changed/);
  assert.equal(during.seq, stable.seq);
  assert.deepEqual(during.delivery, stable.delivery);
  assert.deepEqual(during.metrics, stable.metrics);
  assert.ok(during.details?.result);
  race.mock.restore();
  const after = await read();
  assert.ok(after.seq! > stable.seq!);
  assert.equal(after.warning, undefined);
});
