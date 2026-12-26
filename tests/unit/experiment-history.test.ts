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

import {
  acquireResourceGate,
  blockingExperiments,
} from '../../src/runtime/evolution/exclusion.js';
import { optionalFact } from '../../src/shared/optional-fact.js';
import {
  saveIncident,
  readWatchdog,
} from '../../src/runtime/watchdog/records.js';
import { FileAgentRecorder } from '../../src/runtime/storage/agent-records.js';
import {
  parseAttempts,
  parseCallDetail,
  parseCallTrace,
  parseCallInstructions,
} from '../../web/api/observation-client.js';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import {
  access,
  appendFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  truncate,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Manager } from '../../src/runtime/manager/index.js';
import { createRuntime } from '../../src/runtime/context.js';
import { createServer } from '../../src/entries/web/server.js';
import { ExperimentRecords } from '../../src/runtime/storage/experiment-records.js';
import { FileArtifacts, FileFacts } from '../../src/runtime/storage/index.js';
import { PolicyCheckpoints } from '../../src/runtime/policy/checkpoint.js';
import { ExperimentStore } from '../../src/runtime/storage/experiments.js';
import { ObservationQueries } from '../../src/runtime/services/observation.js';
import { loadRecords } from '../../src/entries/web/analysis/records.js';
import {
  managerFixture,
  measurementFixture,
} from '../helpers/manager-fixture.js';

async function workspace(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'arsi-history-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ExperimentStore(root);
  const files = store.forExperiment('one');
  const { artifacts } = files;
  assert.ok(artifacts instanceof FileArtifacts);
  const queries = new ObservationQueries(
    store,
    (id) => store.forExperiment(id).artifacts,
    root,
  );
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
  const fresh = new ExperimentStore(manager.directory);
  assert.equal((await fresh.read('experiments', 'test')).status, 'failed');
  const { changes } = await manager.history('test');
  assert.ok(!changes.some((event) => event.metric === 'scopes'));
  assert.equal(changes.at(-1)?.type, 'experiment.finished');
});

test('rejected transitions leave the journal, commit boundary and live counters intact', async (t) => {
  const { files, root } = await workspace(t);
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
  const cold = new ExperimentStore(root).forExperiment('one');
  assert.deepEqual(await cold.read('budgets', 'one'), {
    tokens: 5,
    scopes: { cycle: { tokens: 5 } },
  });
  assert.deepEqual(
    (await cold.history.snapshot()).changes().changes.map((event) => event.seq),
    [1, 2, 3],
  );
});

test(
  'a paused publisher keeps its lock and a dead one can be reclaimed',
  { timeout: 30000 },
  async (t) => {
    const { files, root } = await workspace(t);
    await files.charge('tokens', 1, 'initial');
    const module = new URL(
      '../../src/runtime/storage/experiments.ts',
      import.meta.url,
    ).href;
    const writer = async () => {
      const child = spawn(
        process.execPath,
        [
          '--import',
          'tsx',
          '--input-type=module',
          '-e',
          `
      import { once } from 'node:events';
      import { ExperimentStore } from '${module}';
      const files = new ExperimentStore(process.argv[1]).forExperiment('one');
      await files.history.publish(async () => {
        const resume = once(process, 'message');
        process.send('ready');
        await resume;
        return { event: { type: 'usage.recorded', metric: 'tokens', amount: 2, callId: 'held' } };
      });
      process.disconnect();
    `,
          root,
        ],
        { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
      );
      const exited = once(child, 'exit');
      t.after(async () => {
        if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
        await exited;
      });
      assert.equal(
        (await Promise.race([once(child, 'message'), exited]))[0],
        'ready',
      );
      return { child, exited };
    };
    const first = await writer();
    // Simulate an expired heartbeat without a real ten-second wait.
    await utimes(join(files.directory, 'history.jsonl.lock'), 1, 1);
    const pending = files.charge('tokens', 4, 'peer');
    await delay(150);
    first.child.send('resume');
    await pending;
    assert.equal((await first.exited)[0], 0);
    const abandoned = await writer();
    abandoned.child.kill('SIGKILL');
    await abandoned.exited;
    await files.charge('tokens', 8, 'after-crash');
    const index = await new ExperimentStore(root).forExperiment('one').index();
    assert.deepEqual(
      index.changes().changes.map((row) => row.callId),
      ['initial', 'held', 'peer', 'after-crash'],
    );
    assert.equal(index.state.get('budgets')?.tokens, 15);
  },
);

test('PID reuse allows reclaiming a dead publisher lock', async (t) => {
  const { files } = await workspace(t);
  const path = join(files.directory, 'history.jsonl.lock');
  let owner = '';
  await files.history.publish(async () => {
    owner = (await readdir(path))[0]!;
    return undefined;
  });
  if (owner.includes('-unknown-')) {
    t.skip('Process birth identifier unavailable');
    return;
  }
  // Retain a real, live PID and simulate a different process creation time.
  await mkdir(path);
  await mkdir(
    join(path, owner.replace(/-[a-f0-9]{64}-/, '-' + '0'.repeat(64) + '-')),
  );
  await files.charge('tokens', 1, 'new-owner');
  assert.equal((await files.index()).state.get('budgets')?.tokens, 1);
});

test('old unresolved cleanup still prevents resource write-back without migrating any records', async (t) => {
  const { root, store } = await workspace(t);
  const old = new FileFacts(join(root, 'facts'));
  await old.write('cleanup', 'old-instance', {
    experimentId: 'old',
    status: 'failed',
  });
  assert.deepEqual(await blockingExperiments(root, store), []);
  for (const status of ['failed', 'unconfirmed', 'reconciled', 'succeeded']) {
    await old.write('cleanup', 'old', { experimentId: 'old', status });
    assert.deepEqual(
      await blockingExperiments(root, store),
      ['failed', 'unconfirmed'].includes(status) ? ['old'] : [],
    );
  }
  assert.deepEqual(await store.experimentIds(), []);
});

test('concurrent publishers share one committed prefix, discard only a torn tail and reject truncation', async (t) => {
  const { root, files } = await workspace(t);
  const peer = new ExperimentStore(root).forExperiment('one');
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
  // Leave a suffix longer than the replacement event to detect trailing garbage.
  await appendFile(log, '{"seq":14,"type":"unfinished' + 'x'.repeat(4096));
  assert.equal((await peer.history.snapshot()).head.committedSeq, 13);
  await peer.write('experiments', 'one', {
    ...experiment,
    status: 'succeeded',
    output: { value: 42 },
  });
  const repaired = await readFile(log);
  assert.deepEqual(repaired.subarray(0, committed.length), committed);
  assert.equal(
    repaired.length,
    (await peer.history.snapshot()).head.committedBytes,
  );
  assert.deepEqual((await files.read('experiments', 'one')).output, {
    value: 42,
  });
  const copy = join(root, 'copy');
  await cp(files.directory, join(copy, 'experiments', 'one'), {
    recursive: true,
  });
  const fresh = new ExperimentStore(copy).forExperiment('one');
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
  const { root, store, queries, files } = await workspace(t);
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
  await files.publishCandidate(candidate, 'commit');
  await files.publishCandidate(candidate, 'propose');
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
  const cold = new ExperimentStore(root).forExperiment('one');
  const reads = t.mock.method(files.artifacts, 'readJson');
  const coldReads = t.mock.method(cold.artifacts, 'readJson');
  const batch = await queries.snapshot('one');
  const { changes } = (await cold.index()).changes();
  assert.equal(batch.calls.length, 2);
  assert.equal(batch.candidates[0].createdByAttemptId, 'commit');
  assert.equal(
    changes.find((e) => e.attemptId === 'commit')?.parentAttemptId,
    'propose',
  );
  assert.equal(changes.at(-1)?.retryOf, 'propose');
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
  assert.equal(coldReads.mock.callCount(), 1);
  assert.equal((await queries.attempts('one', 'propose')).length, 2);
  assert.equal(reads.mock.callCount(), 0);
  assert.equal(
    (await queries.callDetail('one', 'propose', 'propose')).input?.text,
    JSON.stringify(huge),
  );
  await assert.rejects(queries.calls('other'), /Truncated committed/);
  await assert.rejects(queries.changes('one', batch.seq! + 1), /cursor/);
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
  const source = runtime.manager.observations;
  const snapshots = t.mock.method(source, 'snapshot');
  const changes = t.mock.method(source, 'changes');
  const first = await loadRecords(source, 'one');
  assert.equal(first.calls.items[0].status, 'running');
  await records.write('calls', 'propose', {
    ...call,
    status: 'succeeded',
    output: { candidateRef: 'c1' },
  });
  const updated = await loadRecords(source, 'one', first);
  assert.deepEqual(
    updated.calls.items.map((row) => row.status),
    ['succeeded'],
  );
  assert.equal((await runtime.manager.history('one', 2)).through, updated.seq);
  assert.equal(await loadRecords(source, 'one', updated), updated);
  assert.equal(snapshots.mock.callCount(), 1);
  assert.deepEqual(
    changes.mock.calls.map((call) => call.arguments[1]),
    [2, 3],
  );
  const view = await server.inject({
    url: '/api/observation/experiments/one/views/calls',
  });
  assert.equal(view.statusCode, 200, view.body);
  assert.equal(view.body.includes('private-value'), false);
  assert.equal(
    (
      await server.inject({
        url: '/api/observation/experiments/one/changes?after=1&limit=501',
      })
    ).statusCode,
    400,
  );
});

test('a damaged metric can be repaired and Retry replaces the cached prefix after a restore', async (t) => {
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
  const { manager } = runtime;
  const files = new ExperimentStore(manager.directory).forExperiment('one');
  const { artifacts } = files;
  assert.ok(artifacts instanceof FileArtifacts);
  const backup = join(root, 'backup');
  await files.write('experiments', 'one', experiment);
  await files.write('calls', call.callId, call);
  await cp(files.directory, backup, { recursive: true });
  await files.write('candidates', 'c1', candidate);
  const definition = { unit: 'points', description: 'Fixture score' };
  const definitionRef = await artifacts.putJson(definition);
  const measurement = {
    ref: 'score',
    callId: call.callId,
    experimentId: 'one',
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
  };
  await files.recordMeasurement(measurement, 0);
  const other = structuredClone(measurement);
  other.ref = 'healthy';
  other.metrics.score.definitionRef = await artifacts.putJson({
    ...definition,
    description: 'Healthy',
  });
  await files.recordMeasurement(other, 0);
  await rm(join(artifacts.directory, definitionRef.slice(9) + '.json'));
  const source = runtime.manager.observations;
  const snapshots = t.mock.method(source, 'snapshot');
  const changes = t.mock.method(source, 'changes');
  const incomplete = await loadRecords(source, 'one');
  assert.equal(incomplete.calls.total, 1);
  assert.equal(incomplete.candidates.total, 1);
  assert.ok(incomplete.measurementError?.includes(definitionRef));
  assert.match(incomplete.measurementError!, /score/);
  assert.deepEqual(
    incomplete.measurements.items.map((m) => m.ref),
    ['healthy'],
  );
  assert.equal(incomplete.seq, null);
  await artifacts.putJson(definition);
  const healthy = await loadRecords(source, 'one', incomplete);
  assert.equal(healthy.measurements.total, 2);
  assert.equal(healthy.measurementError, undefined);
  await rm(files.directory, { recursive: true });
  await cp(backup, files.directory, { recursive: true });
  const retry = await loadRecords(source, 'one');
  assert.equal(snapshots.mock.callCount(), 3);
  assert.equal(retry.seq, 2);
  assert.equal(retry.candidates.total, 0);
  assert.equal(retry.measurements.total, 0);
  await new ExperimentStore(manager.directory)
    .forExperiment('one')
    .write('candidates', 'c1', candidate);
  assert.equal((await loadRecords(source, 'one', retry)).candidates.total, 1);
  assert.equal(changes.mock.calls.at(-1)?.arguments[1], 2);
});

test('evolution status, definition history and retried usage survive a cold restore', async (t) => {
  const { files, root } = await workspace(t);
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
  const cold = new ExperimentStore(root).forExperiment('one');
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
    await files.recordMeasurement(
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
      8,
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

test('a Dashboard refresh can cross 5,000 calls without reloading earlier pages', async () => {
  const total = 5001;
  const urls: number[] = [];
  const batch = async (after: number, seq?: number) => {
    if (after > 0 && after < total) assert.equal(seq, total);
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
    return {
      seq: total,
      nextOffset: through === total ? null : through,
      calls,
      candidates: [],
      measurements: [],
    };
  };
  const source: Parameters<typeof loadRecords>[0] = {
    snapshot: (_id, offset, _limit, seq) => batch(offset ?? 0, seq),
    changes: (_id, after) => batch(after),
  };
  const records = await loadRecords(source, 'large');
  assert.equal(records.calls.total, total);
  assert.equal(records.seq, total);
  assert.equal(await loadRecords(source, 'large', records), records);
  assert.deepEqual(
    urls,
    [0, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000, 5001],
  );
});

test('call writes keep input in the start event and reject late outcomes after a retry', async (t) => {
  const { files, root } = await workspace(t);
  const records = new ExperimentRecords('one', files);
  await records.saveExperiment(experiment);
  const receipt = { ...call, input: 'original-input' };
  await records.startCall(receipt);
  await records.updateCallMetadata(receipt, { note: 'admitted' });
  await records.finishCall(receipt, { status: 'failed', error: 'rejected' });
  const retry = { ...receipt, attemptId: 'again' };
  await records.startCall(retry);
  await assert.rejects(
    records.finishCall(receipt, { status: 'succeeded', output: {} }),
    /inactive/,
  );
  await records.finishCall(retry, { status: 'succeeded', output: 'accepted' });
  const cold = new ExperimentStore(root).forExperiment('one');
  const index = await cold.index();
  assert.deepEqual(
    index.events.slice(2, 4).map((row) => row.data),
    [
      { metadata: { note: 'admitted' } },
      { status: 'failed', error: 'rejected' },
    ],
  );
  assert.deepEqual(
    index
      .changes()
      .changes.slice(1)
      .map((row) => row.type),
    [
      'attempt.started',
      'attempt.updated',
      'attempt.finished',
      'attempt.started',
      'attempt.finished',
    ],
  );
  assert.deepEqual(await cold.read('calls', 'propose'), {
    ...retry,
    status: 'succeeded',
    output: 'accepted',
  });
});

test('snapshot and incremental pages count visible records and preserve updates during paging', async (t) => {
  const { files, queries } = await workspace(t);
  const records = new ExperimentRecords('one', files);
  await records.saveExperiment(experiment);
  await records.startCall(call);
  await files.charge('operations', 1, 'propose');
  await records.publishCandidate(candidate, call.callId);
  const first = await queries.snapshot('one', 0, 1);
  assert.equal(first.calls[0].status, 'running');
  assert.equal(first.nextOffset, 1);
  assert.ok(!('changes' in first));
  const seq = first.seq!;
  await records.finishCall(call, {
    status: 'succeeded',
    output: { candidateRefs: ['c1', 'c2'] },
  });
  await records.publishCandidate({ ...candidate, ref: 'c2' }, call.callId);
  const second = await queries.snapshot('one', first.nextOffset, 1, seq);
  assert.equal(second.nextOffset, null);
  assert.equal(second.seq, seq);
  assert.deepEqual(
    second.candidates.map((c) => c.ref),
    ['c1'],
  );
  const update = await queries.changes('one', seq, 0, 1);
  assert.equal(update.calls[0].status, 'succeeded');
  const rest = await queries.changes(
    'one',
    seq,
    update.nextOffset!,
    2,
    update.seq!,
  );
  assert.deepEqual(
    rest.candidates.map((c) => [c.ref, c.batchPosition]),
    [
      ['c1', 1],
      ['c2', 2],
    ],
  );
  assert.equal(rest.nextOffset, null);
  await files.charge('operations', 1, 'propose');
  const empty = await queries.changes('one', rest.seq!);
  assert.deepEqual(empty, {
    seq: rest.seq! + 1,
    nextOffset: null,
    calls: [],
    measurements: [],
    candidates: [],
  });
  await assert.rejects(queries.snapshot('one', 0, 1, empty.seq! + 1), /cursor/);
});

test('a missing or contradictory head cannot remove a running experiment from resource checks', async (t) => {
  const { root, files, store, queries } = await workspace(t);
  await files.write('experiments', 'one', experiment);
  const path = join(files.directory, 'head.json');
  const head = JSON.parse(await readFile(path, 'utf8'));
  const gate = await acquireResourceGate(root);
  try {
    assert.deepEqual(await blockingExperiments(root, store), ['one']);
    await rm(path);
    const cold = () => new ExperimentStore(root);
    assert.equal((await queries.experiments()).items[0].status, 'unreadable');
    assert.deepEqual(await cold().experimentIds(), ['one']);
    await assert.rejects(blockingExperiments(root, cold()), /commit boundary/);
    for (const status of ['invalid', 'succeeded', undefined]) {
      await writeFile(path, JSON.stringify({ ...head, status }));
      for (const reader of [store, cold()])
        await assert.rejects(
          blockingExperiments(root, reader),
          /summary|status/,
        );
    }
    await writeFile(path, JSON.stringify(head));
    await files.write('experiments', 'one', {
      ...experiment,
      status: 'succeeded',
    });
    assert.deepEqual(await blockingExperiments(root, store), []);
  } finally {
    await gate.release();
  }
});

test('an absent terminal result leaves the journal available for inspection', async (t) => {
  const { files, queries } = await workspace(t);
  await files.write('experiments', 'one', experiment);
  await files.write('calls', call.callId, call);
  await files.write('candidates', 'c1', candidate);
  await files.write('experiments', 'one', {
    ...experiment,
    status: 'succeeded',
    output: { ok: true },
  });
  assert.ok((await queries.details('one')).result);
  await rm(join(files.directory, 'result.json'));
  const overview = await queries.overview('one');
  assert.equal(overview.status, 'succeeded');
  assert.ok(!('output' in overview));
  const rows = await queries.snapshot('one');
  assert.equal(rows.calls.length, 1);
  assert.equal(rows.candidates.length, 1);
  await assert.rejects(
    queries.details('one'),
    /Missing committed experiment result/,
  );
  await assert.rejects(
    files.read('experiments', 'one'),
    /Missing committed experiment result/,
  );
});

test('missing committed state is never treated as an optional fact or replaced during recovery', async (t) => {
  const { root, files, artifacts } = await workspace(t);
  const open = () => new ExperimentStore(root).forExperiment('one');
  assert.equal(await optionalFact(files, 'activations', 'one'), null);
  assert.deepEqual(await readWatchdog(files, 'one'), []);
  await files.write('definitions', 'one', { recipe: {} });
  await files.write('experiments', 'one', {
    ...experiment,
    status: 'succeeded',
    output: { ok: true },
  });
  await files.write('watchdog-startups', 'one', experiment);
  await files.write('activations', 'one', { activationId: 'active' });
  await saveIncident(files, 'one', { id: 'first' });
  const before = await readFile(join(files.directory, 'history.jsonl'));
  for (const kind of ['activations', 'watchdog']) {
    const file = (await files.index()).state.get(kind)!.file;
    await rm(join(files.directory, 'runtime', kind, file + '.json'));
    await assert.rejects(
      optionalFact(open(), kind, 'one'),
      /Missing committed/,
    );
  }
  await assert.rejects(
    saveIncident(open(), 'one', { id: 'second' }),
    /Missing committed/,
  );
  await rm(join(files.directory, 'result.json'));
  const queries = new ObservationQueries(
    new ExperimentStore(root),
    artifacts,
    root,
  );
  await assert.rejects(queries.overview('one'), /Missing committed/);
  await rm(join(files.directory, 'experiment.json'));
  await assert.rejects(
    optionalFact(open(), 'definitions', 'one'),
    /Missing committed/,
  );
  assert.deepEqual(
    await readFile(join(files.directory, 'history.jsonl')),
    before,
  );
});

test('a detached error keeps a redacted summary without loading the receipt bodies', async (t) => {
  const { files, queries, artifacts } = await workspace(t);
  await files.write('experiments', 'one', experiment);
  const input = { token: 'private-fixture-token', padding: 'x'.repeat(5200) };
  const receipt = { ...call, input };
  const error = 'Rejected ' + input.token + ' ' + 'x'.repeat(5000) + ' end';
  await files.commitAttempt(receipt, { type: 'attempt.started' });
  await files.commitAttempt(receipt, {
    type: 'attempt.finished',
    patch: { status: 'failed', error },
  });
  const reads = t.mock.method(artifacts, 'readJson');
  const masked = error.replace(input.token, '[REDACTED]');
  for (const summary of [
    (await queries.snapshot('one')).calls[0],
    (await queries.attempts('one', call.callId))[0],
    (await queries.calls('one')).items[0],
  ])
    assert.equal(summary.error, masked.slice(0, 1024));
  assert.equal(reads.mock.callCount(), 0);
  const detail = await files.read('calls', call.callId);
  assert.equal(detail.error, masked);
  assert.equal('errorPreview' in detail, false);
});

test('an interrupted retry cannot change the recipe of the previous result', async (t) => {
  const { files, root } = await workspace(t);
  const first = { id: 'first' };
  const second = { id: 'second' };
  await files.write('definitions', 'one', { recipe: first });
  const failed = {
    ...experiment,
    status: 'failed',
    recipe: first,
    partialOutput: { count: 1 },
  };
  await files.write('experiments', 'one', failed);
  await files.write('definitions', 'one', {
    recipe: second,
    retry: { previousDefinition: 'first' },
  });
  const cold = new ExperimentStore(root).forExperiment('one');
  assert.deepEqual(await cold.read('experiments', 'one'), failed);
  assert.deepEqual((await cold.read('definitions', 'one')).recipe, second);
  const resumed = { ...experiment, recipe: second };
  await cold.write('experiments', 'one', resumed);
  assert.deepEqual(await cold.read('experiments', 'one'), resumed);
});

test('detached call inputs protect SDK errors and missing artifacts cannot trigger replay', async (t) => {
  const { root, files, artifacts, queries } = await workspace(t);
  await files.write('experiments', 'one', experiment);
  const input = { token: 'fixture-token', padding: 'x'.repeat(5000) };
  const receipt = { ...call, input };
  await files.commitAttempt(receipt, { type: 'attempt.started' });
  await files.commitAttempt(receipt, {
    type: 'attempt.finished',
    patch: { status: 'failed', error: 'Rejected ' + input.token },
  });
  const ref = await artifacts.putJson(input);
  await rm(join(artifacts.directory, ref.slice('artifact:'.length) + '.json'));
  const cold = new ExperimentStore(root).forExperiment('one');
  await assert.rejects(
    optionalFact(cold, 'calls', call.callId),
    /Missing committed input artifact/,
  );
  const attempts = await queries.attempts('one', call.callId);
  assert.equal(attempts[0].error, 'Rejected [REDACTED]');
});

test('policy checkpoints keep the exact producing attempt across retries and cold recovery', async (t) => {
  const { files, root, artifacts } = await workspace(t);
  const checkpoints = new PolicyCheckpoints(files, 'one');
  const path = 'steps/propose';
  const receipt = { ...call, path, parentCallId: 'root' };
  const output = { text: 'initial-output-' + 'x'.repeat(5000) };
  const value = { result: { kind: 'completed', output }, patch: { count: 1 } };
  const step = { identity: 'policy', kind: 'step' as const, path, value };
  await files.commitAttempt(receipt, { type: 'attempt.started' });
  await files.commitAttempt(receipt, {
    type: 'attempt.finished',
    patch: { status: 'succeeded', output },
  });
  await checkpoints.append(step);
  const dir = join(files.directory, 'runtime/checkpoints/entries');
  const persisted = await readFile(join(dir, 'one.0.json'), 'utf8');
  assert.ok(!persisted.includes('initial-output-'));
  assert.ok(persisted.includes(receipt.callId));
  const retry = { ...receipt, attemptId: 'retry' };
  await files.commitAttempt(retry, { type: 'attempt.started' });
  await files.commitAttempt(retry, {
    type: 'attempt.finished',
    patch: { status: 'succeeded', output: { text: 'new' } },
  });
  const cold = new ExperimentStore(root).forExperiment('one');
  const restored = await new PolicyCheckpoints(cold, 'one').restore();
  assert.deepEqual(restored?.journal, { [path]: value });
  assert.deepEqual((await cold.list('checkpoint-entries'))[0].value, value);
  const artifact = await artifacts.putJson(output);
  await rm(
    join(artifacts.directory, artifact.slice('artifact:'.length) + '.json'),
  );
  await assert.rejects(
    new PolicyCheckpoints(cold, 'one').restore(),
    /Missing committed output artifact/,
  );
});

test('policy recovery keeps inline step state separate from call output references', async (t) => {
  const { files, root } = await workspace(t);
  const path = 'steps/propose';
  const receipt = { ...call, path, parentCallId: 'root', attemptId: 'second' };
  const output = { candidateRef: 'chosen' };
  await files.commitAttempt(receipt, { type: 'attempt.started' });
  await files.commitAttempt(receipt, {
    type: 'attempt.finished',
    patch: { status: 'succeeded', output },
  });
  const checkpoints = new PolicyCheckpoints(files, 'one');
  const value = { result: { kind: 'completed', output }, patch: {} };
  await checkpoints.append({ identity: 'policy', kind: 'step', path, value });
  await checkpoints.append({
    identity: 'policy',
    kind: 'step',
    path: 'steps/save',
    value,
  });
  const dir = join(files.directory, 'runtime/checkpoints/entries');
  const entry = join(dir, 'one.0.json');
  const persisted = await readFile(entry, 'utf8');
  assert.ok(persisted.includes('propose-second'));
  assert.ok(!persisted.includes('chosen'));
  const cold = new ExperimentStore(root).forExperiment('one');
  const restored = await new PolicyCheckpoints(cold, 'one').restore();
  assert.deepEqual(restored?.journal, { [path]: value, 'steps/save': value });
  await writeFile(
    entry,
    persisted.replace('propose-second', 'unknown-attempt'),
  );
  await assert.rejects(
    new PolicyCheckpoints(cold, 'one').restore(),
    /checkpoint.*attempt/i,
  );
});

test('a broken head is isolated in the Dashboard and still blocks strict reads and writes', async (t) => {
  const { files, store, queries } = await workspace(t);
  await files.write('experiments', 'one', experiment);
  const bad = store.forExperiment('two');
  await bad.write('experiments', 'two', { ...experiment, id: 'two' });
  const journal = join(bad.directory, 'history.jsonl');
  const original = await readFile(journal);
  await writeFile(
    join(bad.directory, 'head.json'),
    '{"secret":"private-marker"',
  );
  const list = await queries.experiments();
  assert.deepEqual(
    list.items.map((e) => [e.id, e.status]),
    [
      ['one', 'unconfirmed'],
      ['two', 'unreadable'],
    ],
  );
  assert.ok(list.items[1].error);
  assert.ok(!JSON.stringify(list).includes('private-marker'));
  assert.equal((await queries.snapshot('one')).seq, 1);
  await assert.rejects(store.list('experiments'));
  await assert.rejects(queries.snapshot('two'));
  await assert.rejects(bad.charge('operations', 1, 'test'));
  assert.deepEqual(await readFile(journal), original);
});

test('SDK stores without journals refresh complete snapshots without requesting history', async (t) => {
  const { root } = await workspace(t);
  const facts = new FileFacts(join(root, 'custom'));
  const runtime = await createRuntime({
    rootDirectory: root,
    homeDirectory: false,
    facts,
  });
  const server = await createServer(runtime, { publicReadOnly: true });
  t.after(async () => {
    await server.close();
    await runtime.dispose();
  });
  const records = new ExperimentRecords('one', facts);
  await records.saveExperiment(experiment);
  await records.startCall(call);
  const source = runtime.manager.observations;
  const snapshots = t.mock.method(source, 'snapshot');
  const changes = t.mock.method(source, 'changes');
  const before = await loadRecords(source, 'one');
  assert.equal(before.seq, null);
  await records.finishCall(call, { status: 'succeeded', output: {} });
  const after = await loadRecords(source, 'one', before);
  assert.equal(after.calls.items[0].status, 'succeeded');
  assert.equal(snapshots.mock.callCount(), 2);
  assert.equal(changes.mock.callCount(), 0);
});

test('an interrupted start leaves the last operation available on resume', async (t) => {
  let executions = 0;
  const fixture = await managerFixture(
    async () => {
      executions++;
      return {};
    },
    { budget: { operations: 2, elapsedWallMs: 60000 } },
  );
  t.after(fixture.dispose);
  const { manager } = fixture;
  const store = manager.records('test');
  const commit = store.commitAttempt!.bind(store);
  store.commitAttempt = async (record, change) => {
    if (record.bindingId === 'driver' && change.type === 'attempt.started')
      throw new Error('interrupted before admission');
    return commit(record, change);
  };
  await assert.rejects(fixture.run(), /interrupted before admission/);
  store.commitAttempt = commit;
  const cold = new ExperimentStore(manager.directory).forExperiment('test');
  assert.equal((await cold.read('budgets', 'test')).operations, 1);
  assert.equal(executions, 0);
  await manager.run(join(manager.rootDirectory, 'recipe.yaml'), {
    id: 'test',
    resume: true,
  });
  assert.equal(executions, 1);
  assert.equal((await cold.read('budgets', 'test')).operations, 2);
  const { changes } = await manager.history('test');
  const starts = changes.filter((e) => e.type === 'attempt.started');
  assert.equal(starts.length, 2);
  assert.ok(
    starts.every(
      (e) => e.metric === 'operations' && e.amount === 1 && e.attemptId,
    ),
  );
});

test('a truncated sibling is marked unreadable without breaking named evolution queries', async (t) => {
  const fixture = await managerFixture(async () => ({}));
  t.after(fixture.dispose);
  await fixture.run();
  const { manager } = fixture;
  await manager.facts.write('experiments', 'sibling', {
    id: 'sibling',
    status: 'succeeded',
  });
  await truncate(
    join(manager.directory, 'experiments', 'sibling', 'history.jsonl'),
    0,
  );
  const queries = new ObservationQueries(
    manager.facts,
    manager.artifactsFor,
    manager.directory,
  );
  assert.deepEqual(await manager.snapshots('memory').list('test'), []);
  assert.deepEqual(await manager.snapshots('reflection').list('test'), []);
  assert.equal(
    (await queries.experiments()).items.find((item) => item.id === 'sibling')
      ?.status,
    'unreadable',
  );
  const revision = {
    experimentId: 'test',
    ref: 'saved',
    rootRef: 'saved',
    binding: 'driver',
  };
  await manager.records('test').write('memory-revisions', 'saved', revision);
  const preview = await manager
    .snapshots('memory')
    .show('saved', { experimentId: 'test' });
  assert.equal(preview.memoryID, 'saved');
  assert.equal(preview.applicationAllowed, false);
  assert.match(JSON.stringify(preview.restrictions), /workspace safety/);
  await assert.rejects(
    manager.snapshots('memory').apply('saved'),
    /Truncated committed/,
  );
  await assert.rejects(manager.list(), /Truncated committed/);
  await assert.rejects(
    manager.snapshots('memory').list('sibling'),
    /Truncated committed/,
  );
});

test('attempt selection keeps failed inputs, instructions, traces and payloads under their original owner', async (t) => {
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
  const { manager } = runtime;
  const store = manager.records('one');
  await store.write('experiments', 'one', experiment);
  const agent = {
    ...call,
    callId: 'agent',
    parentCallId: 'propose',
    contractId: 'contract.agent',
    pluginId: 'agent.pi',
    bindingId: 'agent',
  };
  const base = join(manager.directory, 'experiments', 'one', 'traces', 'agent');
  for (const retry of [false, true]) {
    const key: Record<string, string> = retry ? { attemptId: 'again' } : {};
    const word = retry ? 'current' : 'first';
    await store.write('calls', 'propose', { ...call, ...key });
    await store.write('calls', 'agent', {
      ...agent,
      ...key,
      input: { password: 'private-value', task: word },
      ...(retry
        ? { status: 'succeeded', output: 'new result' }
        : { status: 'failed', error: 'old failure' }),
    });
    const writer = new FileAgentRecorder(
      retry ? join(base, 'attempts', 'again') : base,
    );
    writer.record({
      runId: 'main',
      event: { type: 'task.submitted', text: word + ' private-value' },
    });
    writer.record({
      runId: 'main',
      event: {
        type: 'message.completed',
        messageId: 'reply',
        role: 'assistant',
        text: word.repeat(2000),
      },
    });
    await writer.close();
  }
  const url = '/api/observation/experiments/one/calls/agent';
  const get = async (suffix: string) => {
    const res = await server.inject(url + suffix);
    assert.equal(res.statusCode, 200, res.body.slice(0, 80));
    assert.ok(!res.body.includes('private-value'));
    return res.json();
  };
  const attempts = parseAttempts(await get('/attempts'));
  assert.deepEqual(
    attempts.map((a) => [
      a.attemptId,
      a.status,
      a.retryOf,
      a.parentAttemptId,
      a.ownerAttemptId,
    ]),
    [
      ['agent', 'failed', null, 'propose', 'propose'],
      ['agent-again', 'succeeded', 'agent', 'propose-again', 'propose-again'],
    ],
  );
  assert.deepEqual(
    attempts,
    await manager.observations.attempts('one', 'agent'),
  );
  // A retry that reuses the main Agent also inherits its sub-agent session.
  const sub = {
    ...agent,
    callId: 'sub',
    parentCallId: 'agent',
    status: 'succeeded',
  };
  await store.write('calls', 'sub', sub);
  await store.write('calls', 'propose', { ...call, attemptId: 'third' });
  await store.reuseAgent!({ ...agent, attemptId: 'again' }, 'propose-third');
  const reused = parseAttempts(await get('/attempts'));
  assert.deepEqual(reused[1].reusedByAttemptIds, ['propose-third']);
  const nested = await manager.observations.attempts('one', 'sub');
  assert.equal(nested[0].ownerAttemptId, 'propose-again');
  assert.deepEqual(nested[0].reusedByAttemptIds, ['propose-third']);
  assert.equal(parseCallDetail(await get('')).attemptId, 'agent-again');
  const first = parseCallDetail(await get('/attempts/agent'));
  assert.equal(first.error, 'old failure');
  assert.match(first.input!.text, /first/);
  assert.equal(first.output, null);
  const instructions = parseCallInstructions(
    await get('/attempts/agent/instructions'),
  );
  assert.match(instructions.submittedTask!.text, /first/);
  const trace = parseCallTrace(await get('/attempts/agent/trace'));
  const ref = trace.items[1].payloadRef;
  assert.ok(ref);
  assert.equal(
    (await get('/attempts/agent/agent/payloads/' + ref)).text,
    'first'.repeat(2000),
  );
  assert.equal(
    (await server.inject(url + '/agent/payloads/' + ref)).statusCode,
    404,
  );
  assert.equal(
    (await server.inject(url + '/attempts/propose/trace')).statusCode,
    404,
  );
  assert.equal(
    (await server.inject(url.replace('/one/', '/two/') + '/attempts/agent'))
      .statusCode,
    404,
  );
  assert.deepEqual(
    await manager.observations.callTrace('one', 'agent', 0, 50, 'agent'),
    trace,
  );
});

test('operation debits share the attempt boundary including scoped retries and free sealed replay', async (t) => {
  const { files, root } = await workspace(t);
  const records = new ExperimentRecords('one', files);
  await records.saveExperiment(experiment);
  const debit = {
    scope: 'cycle',
    counters: { operations: 1, scopes: { cycle: { operations: 1 } } },
  };
  await records.startCall(call, debit);
  await assert.rejects(
    records.startCall(call, debit),
    /Invalid attempt transition/,
  );
  await records.finishCall(call, { status: 'failed', error: 'interruption' });
  const replay = {
    ...call,
    attemptId: 'replay',
    recoveredFrom: 'propose-replay',
  };
  await records.startCall(replay);
  const cold = new ExperimentStore(root).forExperiment('one');
  assert.deepEqual(await cold.read('budgets', 'one'), debit.counters);
  assert.equal(
    (await cold.read('call-attempts', 'propose-replay')).status,
    'failed',
  );
  await records.startCall(
    { ...call, attemptId: 'retry', recoveredFrom: 'propose-retry' },
    {
      ...debit,
      counters: { operations: 2, scopes: { cycle: { operations: 2 } } },
    },
  );
  assert.deepEqual(await cold.read('budgets', 'one'), {
    operations: 2,
    scopes: { cycle: { operations: 2 } },
  });
});

test('a copied experiment owns its candidate, measurement and detached call artifacts', async (t) => {
  const fixture = await managerFixture(async (context) => {
    const measurementRef = await context.recordMeasurement(
      await measurementFixture(context),
    );
    return { measurementRef, large: context.experimentId.repeat(5000) };
  });
  t.after(fixture.dispose);
  const { manager } = fixture;
  const recipe = join(manager.rootDirectory, 'recipe.yaml');
  const [first] = await Promise.all([
    fixture.run(),
    manager.run(recipe, { id: 'other' }),
  ]);
  const { directory } = manager;
  const listed = (await manager.list()).find((row) => row.id === 'test');
  assert.deepEqual(listed, await manager.get('test'));
  assert.deepEqual(listed?.output, first.output);
  assert.ok(listed?.recipe && listed.usage);
  assert.equal((await manager.facts.list('experiments'))[0].output, undefined);
  await assert.rejects(access(join(directory, 'artifacts')), {
    code: 'ENOENT',
  });
  const a = manager.artifactsFor('test');
  const b = manager.artifactsFor('other');
  const data = { marker: 'same-content' };
  const ref = await a.putJson(data);
  assert.equal(await a.putJson(data), ref);
  assert.equal(await b.putJson(data), ref);
  const dir = join(directory, 'experiments', 'test');
  const name = ref.slice(9) + '.json';
  assert.equal(
    (await readdir(join(dir, 'artifacts'))).filter((n) => n === name).length,
    1,
  );
  const isolated = join(directory, 'isolated');
  await cp(dir, join(isolated, 'experiments', 'test'), { recursive: true });
  await rm(join(dir, 'artifacts', name));
  await assert.rejects(a.readJson(ref), { code: 'ENOENT' });
  assert.deepEqual(await b.readJson(ref), data);
  await rm(join(directory, 'experiments'), { recursive: true });
  const store = new ExperimentStore(isolated);
  const records = store.forExperiment('test');
  const queries = new ObservationQueries(
    store,
    (id) => store.forExperiment(id).artifacts,
    isolated,
  );
  assert.deepEqual(await records.artifacts.readJson(ref), data);
  const { candidates, measurements, calls } = await queries.snapshot('test');
  assert.equal(
    (await queries.artifact('test', candidates[0]!.artifactRef)).kind,
    'file-tree',
  );
  assert.equal(measurements[0]?.metrics[0]?.name, 'score');
  const driver = calls.find((c) => c.bindingId === 'driver')!;
  assert.deepEqual(
    (await records.read('calls', driver.callId)).output,
    first.output,
  );
  assert.equal((await queries.metricRecords('test')).items.length, 2);
});

test('custom artifact storage serves execution and cold queries in the same experiment', async (t) => {
  const fixture = await managerFixture(async () => ({
    text: 'x'.repeat(5000),
  }));
  t.after(fixture.dispose);
  const { rootDirectory, options } = fixture.manager;
  const open = () =>
    new Manager({
      registry: options.registry,
      rootDirectory,
      artifactsFor: (id) =>
        new FileArtifacts(join(rootDirectory, 'custom', id)),
    });
  const manager = open();
  t.after(() => manager.dispose());
  const recipe = join(rootDirectory, 'recipe.yaml');
  const result = await manager.run(recipe, { id: 'custom' });
  assert.equal(result.status, 'succeeded');
  await assert.rejects(
    access(join(manager.directory, 'experiments', 'custom', 'artifacts')),
    { code: 'ENOENT' },
  );
  const cold = open();
  t.after(() => cold.dispose());
  const { candidates, calls } = await cold.observations.snapshot('custom');
  const ref = candidates[0]!.artifactRef;
  assert.equal(
    (await cold.observations.artifact('custom', ref)).kind,
    'file-tree',
  );
  await assert.rejects(cold.artifactsFor('sibling').readJson(ref), {
    code: 'ENOENT',
  });
  const driver = calls.find((call) => call.bindingId === 'driver')!;
  assert.deepEqual(
    (await cold.records('custom').read('calls', driver.callId)).output,
    result.output,
  );
  const supervised = join(rootDirectory, 'supervised.yaml');
  await writeFile(
    supervised,
    (await readFile(recipe, 'utf8')).replace(
      'watchdog: false',
      'watchdog: { mode: basic }',
    ),
  );
  await assert.rejects(
    manager.run(supervised, { id: 'supervised' }),
    /artifactsFor.*watchdog: false/,
  );
  const host = new Manager({
    registry: options.registry,
    rootDirectory,
    facts: manager.facts,
  });
  t.after(() => host.dispose());
  await assert.rejects(
    host.run(supervised, { id: 'host-only' }),
    /facts.*watchdog: false/,
  );
  assert.deepEqual(await manager.experimentIds(), ['custom']);
});

test('a new definition resumes an interrupted running experiment without repeating initialization', async (t) => {
  const { files } = await workspace(t);
  await files.write('definitions', 'one', { recipe: { id: 'test' } });
  await files.write('experiments', 'one', experiment);
  await files.write('experiments', 'one', { ...experiment, application: {} });
  await files.write('definitions', 'one', {
    recipe: { id: 'test' },
    retry: { previousDefinition: 'first' },
  });
  await files.write('experiments', 'one', experiment);
  const history = await readFile(
    join(files.directory, 'history.jsonl'),
    'utf8',
  );
  assert.deepEqual(
    history.match(/experiment\.(started|initialized|resumed)/g),
    ['experiment.started', 'experiment.initialized', 'experiment.resumed'],
  );
});
