import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendFile,
  cp,
  mkdtemp,
  readFile,
  rm,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRuntime } from '../../src/runtime/context.js';
import { createServer } from '../../src/entries/web/server.js';
import { FileArtifacts } from '../../src/runtime/storage/index.js';
import { ExperimentStore } from '../../src/runtime/storage/experiments.js';
import { ObservationQueries } from '../../src/runtime/services/observation.js';
import { loadRecords } from '../../web/api/experiment-records.js';
import { managerFixture } from '../helpers/manager-fixture.js';

async function workspace(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'arsi-history-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const artifacts = new FileArtifacts(join(root, 'artifacts'));
  const store = new ExperimentStore(root, artifacts);
  const files = store.forExperiment('one');
  const queries = new ObservationQueries(store, artifacts, root);
  return { root, artifacts, store, files, queries };
}

const experiment = { id: 'one', status: 'running', recipeId: 'test' };
const call = {
  experimentId: 'one',
  callId: 'propose',
  status: 'running',
  bindingId: 'proposer',
  pluginId: 'fixture.proposer',
  path: 'loop/0/propose',
};
const candidate = {
  ref: 'c1',
  experimentId: 'one',
  artifactRef: 'artifact:' + 'a'.repeat(64),
};

test('a reserved plugin charge leaves the failed experiment readable after restart', async (t) => {
  const fixture = await managerFixture(async (context) => {
    await context.charge('scopes', 1);
    return {};
  });
  t.after(fixture.dispose);
  await assert.rejects(fixture.run(), /Budget metric "scopes" is reserved/);
  const { manager } = fixture;
  const fresh = new ExperimentStore(manager.directory, manager.artifacts);
  assert.equal((await fresh.read('experiments', 'test')).status, 'failed');
  const { changes } = await manager.history('test');
  assert.ok(!changes.some((event) => event.metric === 'scopes'));
  assert.equal(changes.at(-1)?.type, 'experiment.finished');
});

test('rejected transitions leave the journal, commit boundary and live counters intact', async (t) => {
  const { files, root, artifacts } = await workspace(t);
  await files.write('experiments', 'one', experiment);
  await files.charge('tokens', 2, 'first', 'cycle');
  const readPrefix = () =>
    Promise.all(
      ['head.json', 'history.jsonl'].map((name) =>
        readFile(join(files.directory, name)),
      ),
    );
  const before = await readPrefix();
  const live = await files.history.snapshot();
  const previous = structuredClone(live.state.get('budgets'));
  await assert.rejects(
    files.charge('scopes', 1, 'bad'),
    /Invalid budget counter/,
  );
  assert.deepEqual(await readPrefix(), before);
  assert.deepEqual(live.state.get('budgets'), previous);
  await files.charge('tokens', 3, 'second', 'cycle');
  const cold = new ExperimentStore(root, artifacts).forExperiment('one');
  assert.deepEqual(await cold.read('budgets', 'one'), {
    tokens: 5,
    scopes: { cycle: { tokens: 5 } },
  });
  assert.deepEqual(
    (await cold.history.snapshot()).changes().changes.map((event) => event.seq),
    [1, 2, 3],
  );
});

test('concurrent publishers share one committed prefix, discard only a torn tail and reject truncation', async (t) => {
  const { root, artifacts, files } = await workspace(t);
  const peer = new ExperimentStore(root, artifacts).forExperiment('one');
  await files.write('experiments', 'one', experiment);
  const log = join(files.directory, 'history.jsonl');
  await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      (i % 2 ? files : peer).write('calls', 'key-' + i, {
        ...call,
        callId: 'key-' + i,
        input: '并发',
      }),
    ),
  );
  const snapshot = await files.history.snapshot();
  assert.equal(snapshot.calls.size, 12);
  assert.equal(snapshot.head.committedSeq, 13);
  const committed = await readFile(log);
  assert.equal(snapshot.head.committedBytes, committed.length);
  await appendFile(log, '{"seq":14,"type":"unfinished');
  assert.equal((await peer.history.snapshot()).head.committedSeq, 13);
  await peer.write('experiments', 'one', {
    ...experiment,
    status: 'succeeded',
    output: { value: 42 },
  });
  assert.deepEqual(
    (await readFile(log)).subarray(0, committed.length),
    committed,
  );
  assert.deepEqual((await files.read('experiments', 'one')).output, {
    value: 42,
  });
  const copy = join(root, 'copy');
  await cp(files.directory, join(copy, 'experiments', 'one'), {
    recursive: true,
  });
  const fresh = new ExperimentStore(
    copy,
    new FileArtifacts(join(copy, 'artifacts')),
  ).forExperiment('one');
  assert.deepEqual((await fresh.read('experiments', 'one')).output, {
    value: 42,
  });
  assert.deepEqual(
    (await fresh.history.snapshot()).changes(12, 2).changes.map((e) => e.seq),
    [13, 14],
  );
  await truncate(log, committed.length - 1);
  await assert.rejects(
    files.write('calls', 'propose', call),
    /Truncated committed/,
  );
});

test('attempt history owns lineage and payloads while list queries stay local and lazy', async (t) => {
  const { root, store, queries, artifacts, files } = await workspace(t);
  const other = store.forExperiment('other');
  await other.write('experiments', 'other', { id: 'other', status: 'failed' });
  await writeFile(join(other.directory, 'history.jsonl'), 'damaged');
  await files.write('experiments', 'one', experiment);
  const huge = 'payload-marker'.repeat(1500);
  const first = { ...call, input: huge, metadata: { value: huge } };
  await files.write('calls', 'propose', first);
  await files.write('calls', 'commit', {
    ...call,
    callId: 'commit',
    parentCallId: 'propose',
    bindingId: '_application',
    path: 'commit',
  });
  await files.write('candidates', 'c1', candidate, { callId: 'commit' });
  await files.write('candidates', 'c1', candidate, { callId: 'propose' });
  await assert.rejects(
    files.write('candidates', 'c1', { ...candidate, parentRef: 'c2' }),
    /Immutable/,
  );
  await assert.rejects(
    files.write('measurements', 'm1', { experimentId: 'other' }),
    /another experiment/,
  );
  const failed = {
    ...first,
    status: 'failed',
    metadata: { value: 1 },
    error: 'failed',
  };
  await files.write('calls', 'propose', failed);
  await files.write('call-attempts', 'prior', failed);
  await files.write('calls', 'propose', {
    ...call,
    attemptId: 'retry',
    recoveredFrom: 'prior',
  });
  const cold = new ExperimentStore(root, artifacts).forExperiment('one');
  const reads = t.mock.method(artifacts, 'readJson');
  const batch = await queries.changes('one');
  assert.equal(batch.calls.length, 2);
  assert.equal(batch.candidates[0].createdByAttemptId, 'commit');
  assert.equal(
    batch.changes.find((e) => e.attemptId === 'commit')?.parentAttemptId,
    'propose',
  );
  assert.equal(batch.changes.at(-1)?.retryOf, 'propose');
  assert.equal(JSON.stringify(batch).includes('payload-marker'), false);
  assert.equal(
    (await readFile(join(files.directory, 'history.jsonl'), 'utf8')).includes(
      'payload-marker',
    ),
    false,
  );
  assert.equal((await queries.calls('one')).total, 2);
  assert.equal(reads.mock.callCount(), 0);
  assert.deepEqual(await cold.read('call-attempts', 'prior'), failed);
  assert.equal(reads.mock.callCount(), 1);
  await assert.rejects(queries.calls('other'), /Truncated committed/);
  await assert.rejects(queries.changes('one', batch.through + 1), /cursor/);
});

test('Dashboard polls only committed changes and replaces a running call without duplicating it', async (t) => {
  const { root } = await workspace(t);
  const runtime = await createRuntime({
    rootDirectory: root,
    homeDirectory: false,
  });
  const server = await createServer(runtime, { publicReadOnly: true });
  t.after(async () => {
    await server.close();
    await runtime.dispose();
  });
  const records = runtime.manager.records('one');
  await records.write('experiments', 'one', experiment);
  await records.write('calls', 'propose', {
    ...call,
    input: { password: 'private-value' },
  });
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    urls.push(url);
    const response = await server.inject({ url: '/' + url });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.body.includes('private-value'), false);
    return new Response(response.body, {
      headers: { 'content-type': 'application/json' },
    });
  });
  const signal = new AbortController().signal;
  const first = await loadRecords('/one', undefined, signal);
  assert.equal(first.calls.items[0].status, 'running');
  await records.write('calls', 'propose', {
    ...call,
    status: 'succeeded',
    output: { candidateRef: 'c1' },
  });
  const updated = await loadRecords('/one', first, signal);
  assert.deepEqual(
    updated.calls.items.map((row) => row.status),
    ['succeeded'],
  );
  assert.equal((await runtime.manager.history('one', 2)).through, updated.seq);
  assert.equal(await loadRecords('/one', updated, signal), updated);
  assert.deepEqual(
    urls.map((url) => url.split('?')[1]),
    ['after=0&limit=500', 'after=2&limit=500', 'after=3&limit=500'],
  );
  assert.equal(
    (
      await server.inject({
        url: '/api/observation/experiments/one/changes?limit=501',
      })
    ).statusCode,
    400,
  );
});

test('evolution status, definition history and retried usage survive a cold restore', async (t) => {
  const { files, root, artifacts } = await workspace(t);
  await files.write('definitions', 'one', { recipe: { id: 'before' } });
  await files.write('definitions', 'one', {
    recipe: { id: 'after' },
    retry: { previousDefinition: 'first' },
  });
  const prepared = {
    experimentId: 'one',
    evolutionId: 'cycle',
    status: 'prepared',
    kind: 'memory',
    input: { body: 'x'.repeat(8000) },
    triggerPath: 'round/0',
  };
  await files.write('evolution-runs', 'cycle', prepared);
  const completed = {
    ...prepared,
    status: 'activated',
    result: { memoryRef: 'memory-1' },
  };
  await files.write('evolution-runs', 'cycle', completed);
  await files.charge('tokens', 7, 'call', 'cycle', 'call-retry');
  const cold = new ExperimentStore(root, artifacts).forExperiment('one');
  assert.deepEqual(await cold.read('definition-attempts', 'first'), {
    recipe: { id: 'before' },
  });
  assert.deepEqual(await cold.list('evolution-runs'), [completed]);
  assert.deepEqual(await cold.read('budgets', 'one'), {
    tokens: 7,
    scopes: { cycle: { tokens: 7 } },
  });
  const events = (await cold.history.snapshot()).changes().changes;
  assert.equal(events.at(-1)?.attemptId, 'call-retry');
  assert.deepEqual(
    events.filter((e) => e.type === 'evolution.updated').map((e) => e.status),
    ['prepared', 'activated'],
  );
});

test('metric pagination skips bodies and item artifacts outside the selected rows', async (t) => {
  const { files, queries, artifacts } = await workspace(t);
  await files.write('experiments', 'one', experiment);
  const definitionRef = await artifacts.putJson({
    unit: 'points',
    description: 'Fixture score',
  });
  for (const ref of ['first', 'second']) {
    await files.write(
      'measurements',
      ref,
      {
        ref,
        experimentId: 'one',
        callId: 'evaluate',
        candidateRef: 'c1',
        status: 'succeeded',
        coverage: 'complete',
        metrics: {
          score: {
            value: { kind: 'scalar', value: 1 },
            status: 'available',
            definitionRef,
          },
        },
        itemsRef: 'unavailable',
      },
      { itemCount: 8 },
    );
  }
  const reads = t.mock.method(artifacts, 'readJson');
  const result = await queries.metricRecords('one', 9, 1);
  assert.equal(result.total, 18);
  assert.equal(result.items[0].ref, 'second');
  assert.deepEqual(
    reads.mock.calls.map((call) => call.arguments[0]),
    [definitionRef],
  );
});

test('a Dashboard refresh can cross 5,000 calls without reloading earlier pages', async (t) => {
  const total = 5001;
  const urls: number[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const after = Number(
      new URL(url, 'http://localhost').searchParams.get('after'),
    );
    urls.push(after);
    const through = Math.min(total, after + 500);
    const calls = Array.from({ length: through - after }, (_, i) => ({
      ...call,
      callId: 'c' + (after + i),
      parentCallId: null,
      contractId: null,
      startedAt: null,
      finishedAt: null,
      error: null,
    }));
    return Response.json({
      after,
      through,
      committedSeq: total,
      calls,
      candidates: [],
      measurements: [],
    });
  });
  const signal = new AbortController().signal;
  const records = await loadRecords('/large', undefined, signal);
  assert.equal(records.calls.total, total);
  assert.equal(records.seq, total);
  assert.equal(await loadRecords('/large', records, signal), records);
  assert.deepEqual(
    urls,
    [0, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000, 5001],
  );
});
