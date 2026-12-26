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
import { createHash } from 'node:crypto';
import {
  mkdtemp,
  mkdir,
  rm,
  writeFile,
  symlink,
  open,
  rename,
  unlink,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { FileArtifacts, FileFacts } from '../../src/runtime/storage/index.js';
import { ObservationQueries } from '../../src/runtime/services/observation.js';
import { parseAisbench } from '../../web/api/observation-client.js';

test('native observations use the measurement’s own run, preserve zero and expose only request statistics', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-native-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const facts = new FileFacts(join(root, 'facts')),
    artifacts = new FileArtifacts(join(root, 'artifacts'));
  const query = new ObservationQueries(facts, artifacts, root);
  await facts.write('experiments', 'mine', { id: 'mine' });
  await facts.write('experiments', 'other', { id: 'other' });
  const key = { runId: 'saved', taskId: 'task', attemptId: 'first' };
  const record = { key };
  const run = {
    runId: 'saved',
    resultLayout: { points: { task: 2, other: 4 } },
  };
  const other = { key: { ...key, taskId: 'other' } };
  const snapshotRef = await artifacts.putJson({
    run,
    records: [record, other],
  });
  const profile = await artifacts.putJson({ run, snapshotRef });
  await facts.write('measurements', 'm', {
    experimentId: 'mine',
    ref: 'm',
    callId: 'call',
    profile: { schemaId: 'measurement.aisbench/v1', artifactRef: profile },
  });
  const dir = join(
    root,
    'experiments/mine/traces/call/attempts/first/sdk/saved/c2',
  );
  const report = 'performance/outputs/one/performances/synthetic/synthetic';
  await mkdir(join(dir, report, '..'), { recursive: true });
  const values = {
    [report + '.json']: JSON.stringify({
      'Total Token Throughput': { total: '0 token/s' },
    }),
    [report + '_plot.html']:
      'Plotly.newPlot("plot", ' +
      JSON.stringify([
        {
          type: 'scattergl',
          mode: 'lines',
          xaxis: 'x',
          yaxis: 'y',
          hovertext: ['TTFT(s) Decode(s)'],
          x: {
            dtype: 'f4',
            bdata: Buffer.from(new Float32Array([0, 0.5, NaN]).buffer).toString(
              'base64',
            ),
          },
          y: [3, 3, null],
        },
        {
          type: 'scattergl',
          mode: 'lines',
          xaxis: 'x',
          yaxis: 'y',
          x: [0.5, 2, null],
          y: [3, 3, null],
        },
      ]) +
      ', {});',
    [report + '.csv']:
      'Performance Parameters,Stage,Average,P99,N\nTTFT,total,0 ms,5 ms,1\n',
    [report + '_details.jsonl']: JSON.stringify({
      id: 0,
      success: false,
      input_tokens: 4,
      output_tokens: 0,
      prediction: 'private-payload',
    }),
    'performance/engine-window.json': JSON.stringify({
      status: 'partial',
      series: [{ series: 'active', before: null, after: 0 }],
      window: { active: { mean: 0, peak: 0, samples: 1 } },
    }),
    'performance/engine-series.jsonl': JSON.stringify({
      time: 0,
      values: { active: 0 },
    }),
  };
  await writeFile(
    join(dir, 'measurement.json'),
    JSON.stringify({ key, record }),
  );
  const sibling = join(dir, '..', 'c4');
  await mkdir(sibling);
  await writeFile(
    join(sibling, 'measurement.json'),
    JSON.stringify({ key: other.key, record: other }),
  );
  await writeFile(join(sibling, 'files.json'), '{');
  const files = [];
  for (const [path, content] of Object.entries(values)) {
    await writeFile(join(dir, path), content);
    files.push({
      path,
      sha256: createHash('sha256').update(content).digest('hex'),
    });
  }
  await writeFile(join(dir, 'files.json'), JSON.stringify({ files }));
  const detail = parseAisbench(await query.aisbench('mine', 'm'))![0]!;
  assert.equal(detail.totals['Total Token Throughput'], '0 token/s');
  assert.deepEqual(detail.distribution.rows, [
    ['TTFT', 'total', '0 ms', '5 ms', '1'],
  ]);
  assert.deepEqual(detail.timings, []);
  assert.deepEqual(detail.requests.rows, []);
  assert.match(
    (await query.aisbench('mine', 'm'))![1]!.notes.join(' '),
    /c4.*Malformed/,
  );
  const section = async (name: 'engine' | 'requests') =>
    parseAisbench(
      await query.aisbench('mine', 'm', name, 'c2', detail.reportId),
    )![0]!;
  const brokenRetry = join(
    root,
    'experiments/mine/traces/call/attempts/broken/sdk/saved/c2',
  );
  await mkdir(brokenRetry, { recursive: true });
  await writeFile(join(brokenRetry, 'measurement.json'), '{');
  const recoveredSibling = (await query.aisbench('mine', 'm'))![0]!;
  assert.deepEqual(recoveredSibling.totals, detail.totals);
  assert.match(
    recoveredSibling.notes.join(' '),
    /Skipped unreadable SDK point identities: 1/,
  );
  await writeFile(
    join(brokenRetry, 'measurement.json'),
    JSON.stringify({ key, record }),
  );
  assert.match(
    (await query.aisbench('mine', 'm'))![0]!.notes.join(' '),
    /No unique local copy/,
  );
  await rm(brokenRetry, { recursive: true });
  await writeFile(
    join(dir, 'files.json'),
    JSON.stringify({
      files: files.filter((f) => f.path.startsWith('performance/engine-')),
    }),
  );
  const onlyEngine = (await query.aisbench('mine', 'm'))![0]!;
  assert.equal(onlyEngine.hasEngine, true);
  assert.match(onlyEngine.notes.join(' '), /No dataset report/);
  const independentEngine = (await query.aisbench(
    'mine',
    'm',
    'engine',
    'c2',
  ))!;
  assert.equal(independentEngine.length, 1);
  assert.deepEqual(independentEngine[0]!.samples.rows, [['0', '0']]);
  await writeFile(join(dir, 'files.json'), JSON.stringify({ files }));
  const requests = await section('requests'),
    engine = await section('engine');
  assert.deepEqual(requests.timings, [
    { index: 3, start: 0, firstToken: 0.5, end: 2 },
  ]);
  assert.deepEqual(requests.requests.rows, [['0', 'Failed', '4', '0']]);
  assert.deepEqual(engine.samples.rows, [['0', '0']]);
  assert.deepEqual(engine.engine.rows, [['active', '', '0', '0', '0', '1']]);
  assert.deepEqual(detail.notes, []);
  assert.ok(!JSON.stringify(requests).includes('private-payload'));
  await assert.rejects(query.aisbench('other', 'm'), /not found/);
  const manySamples = Array.from({ length: 300 }, (_, i) =>
    JSON.stringify({ time: i, values: { ['counter' + i]: i } }),
  ).join('\n');
  const samplePath = 'performance/engine-series.jsonl';
  await writeFile(join(dir, samplePath), manySamples);
  await writeFile(
    join(dir, 'files.json'),
    JSON.stringify({
      files: files.map((f) =>
        f.path === samplePath
          ? {
              ...f,
              sha256: createHash('sha256').update(manySamples).digest('hex'),
            }
          : f,
      ),
    }),
  );
  assert.deepEqual((await query.aisbench('mine', 'm'))![0]!.notes, []);
  const limited = await section('engine');
  assert.match(limited.notes.join(' '), /display limit/);
  assert.deepEqual(limited.samples.rows, []);
  assert.equal(limited.engine.rows.length, 1);
  await rm(join(sibling, 'files.json'));
  assert.match(
    (await query.aisbench('mine', 'm'))![1]!.notes.join(' '),
    /c4.*Missing/,
  );
  await writeFile(join(sibling, 'files.json'), ' '.repeat(1024 * 1024 + 1));
  assert.match(
    (await query.aisbench('mine', 'm'))![1]!.notes.join(' '),
    /c4.*limit/,
  );
  const measurement = await facts.read('measurements', 'm');
  const missingIndex = 'artifact:' + 'f'.repeat(64);
  await facts.write('measurements', 'm', {
    ...measurement,
    evidenceIndexRef: missingIndex,
  });
  await writeFile(join(dir, 'measurement.json'), JSON.stringify({ key }));
  const recovered = (await query.aisbench('mine', 'm'))![0]!;
  assert.equal(recovered.source, 'local');
  assert.deepEqual(recovered.totals, detail.totals);
  assert.match(recovered.notes.join(' '), /index could not be read/);
  await writeFile(
    join(dir, 'measurement.json'),
    JSON.stringify({ key, record: { ...record, wrong: true } }),
  );
  const mismatch = (await query.aisbench('mine', 'm'))![0]!;
  assert.equal(mismatch.report, '');
  assert.match(
    mismatch.notes.join(' '),
    /index could not be read.*No unique local copy/,
  );
  await writeFile(
    join(dir, 'measurement.json'),
    JSON.stringify({ key: { ...key, attemptId: 'wrong' } }),
  );
  assert.equal((await query.aisbench('mine', 'm'))![0]!.report, '');
  await writeFile(
    join(dir, 'measurement.json'),
    JSON.stringify({ key, record }),
  );
  await writeFile(
    join(artifacts.directory, missingIndex.slice(9) + '.json'),
    '{}',
  );
  assert.match(
    (await query.aisbench('mine', 'm'))![0]!.notes.join(' '),
    /index failed its integrity check/,
  );
  await facts.write('measurements', 'm', measurement);
  await writeFile(join(dir, report + '.json'), '{}');
  const changed = (await query.aisbench('mine', 'm'))![0]!;
  assert.deepEqual(changed.totals, {});
  assert.deepEqual(changed.distribution, detail.distribution);
  assert.deepEqual(changed.notes, [
    report + '.json could not be verified or read.',
  ]);

  // Keep the original CSV and checksum so only the linked path can invalidate it.
  // Windows directory junctions work without file symlink privileges.
  const csv = join(dir, report + '.csv');
  const link = process.platform === 'win32' ? dirname(csv) : csv;
  const original = join(root, 'original-report');
  await rename(link, original);
  await symlink(
    original,
    link,
    process.platform === 'win32' ? 'junction' : 'file',
  );
  const linked = (await query.aisbench('mine', 'm'))![0]!;
  assert.deepEqual(linked.distribution.rows, []);
  assert.deepEqual(linked.notes, [
    ...changed.notes,
    report + '.csv could not be verified or read.',
  ]);
  await unlink(link);
  await rename(original, link);
  await writeFile(
    join(dir, 'files.json'),
    JSON.stringify({
      files: files.filter((f) => f.path.endsWith('_plot.html')),
    }),
  );
  assert.equal((await section('requests')).timings.length, 1);
  await writeFile(
    join(dir, 'measurement.json'),
    JSON.stringify({ key: other.key, record: other }),
  );
  assert.equal((await query.aisbench('mine', 'm'))![0]!.report, '');
  await writeFile(
    join(dir, report + '.json'),
    JSON.stringify({ 'Total Token Throughput': { total: '8 token/s' } }),
  );
  await rm(csv);
  const archive = await artifacts.capture(join(dir, 'performance'));
  const m = await facts.read('measurements', 'm');
  await facts.write('measurements', 'm', {
    ...m,
    evidenceIndexRef: await artifacts.putJson({
      entries: [
        {
          id: 'task/first/performance',
          itemId: 'task',
          attemptId: 'first',
          kind: 'native-result',
          integrity: 'complete',
          mediaType: 'application/vnd.rsi.file-tree+json',
          artifactRef: archive,
        },
      ],
    }),
  });
  await writeFile(join(dir, report + '.json'), '{}');
  const archived = (await query.aisbench('mine', 'm'))![0]!;
  assert.equal(archived.source, 'archive');
  assert.equal(archived.totals['Total Token Throughput'], '8 token/s');
});

test('an unmatched plot index cannot attach decode latency to another request', async () => {
  const { requestTimings } = await import(
    '../../src/runtime/services/aisbench-timeline.js'
  );
  const trace = {
    type: 'scattergl',
    mode: 'lines',
    xaxis: 'x',
    yaxis: 'y',
    x: [0, 1, null],
    y: [3, 3, null],
  };
  const traces = [
    { ...trace, hovertext: ['TTFT(s) Decode(s)'] },
    { ...trace, x: [1, 2, null], y: [4, 4, null] },
  ];
  assert.throws(
    () =>
      requestTimings(
        'Plotly.newPlot("plot",' + JSON.stringify(traces) + ',{})',
      ),
    /phases do not join/,
  );
});

test('only the corresponding native statistic with matching units and precision covers an ARSI reading', async () => {
  const { nativeMetricCoverage } = await import(
    '../../web/features/experiments/aisbench-metric-coverage.js'
  );
  const empty = { columns: [], rows: [] };
  const report = {
    measurementRef: 'm',
    workload: 'c1',
    report: 's',
    totals: { 'Request Throughput': '3.7465 req/s' },
    distribution: {
      columns: ['Metric', 'Stage', 'P90'],
      rows: [['TTFT', 'total', '0 ms']],
    },
    requests: empty,
    engine: empty,
    samples: empty,
    timings: [],
    engineStatus: '',
    notes: [],
  };
  const metric = {
    name: 'ttftP90',
    unit: 'ms',
    description: 'Native ttftP90',
    status: 'available',
    values: { value: 0 },
    reason: null,
    definitionRef: 'ttft',
  };
  assert.equal(nativeMetricCoverage(report, metric), 'matched');
  assert.equal(
    nativeMetricCoverage(report, { ...metric, unit: 's' }),
    'distinct',
  );
  assert.equal(
    nativeMetricCoverage(report, { ...metric, values: { value: 1 } }),
    'distinct',
  );
  assert.equal(
    nativeMetricCoverage(report, {
      ...metric,
      status: 'unavailable',
      values: {},
    }),
    'native-only',
  );
  assert.equal(
    nativeMetricCoverage({ ...report, distribution: empty }, metric),
    'distinct',
  );
  const rate = {
    ...metric,
    name: 'requestThroughput',
    description: 'Native requestThroughput',
    unit: 'requests/sec',
  };
  assert.equal(
    nativeMetricCoverage(report, { ...rate, values: { value: 3.74651123 } }),
    'matched',
  );
  assert.equal(
    nativeMetricCoverage(report, { ...rate, values: { value: 3.7472 } }),
    'distinct',
  );
});

test('large archived collectors leave small summaries and engine data independently readable', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-archive-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const disk = new FileArtifacts(join(root, 'artifacts'));
  const facts = new FileFacts(join(root, 'facts'));
  const run = { runId: 'r', resultLayout: { points: { task: 1 } } };
  const key = { runId: 'r', taskId: 'task', attemptId: 'one' };
  await facts.write('experiments', 'exp', { id: 'exp' });
  const profile = await disk.putJson({
    run,
    snapshotRef: await disk.putJson({ run, records: [{ key }] }),
  });
  const dir = join(root, 'performance');
  const dataset = 'outputs/run/performances/work/work';
  await mkdir(join(dir, dataset, '..'), { recursive: true });
  await writeFile(join(dir, 'a-unrelated-测试.log'), 'unused');
  await writeFile(join(dir, dataset + '.json'), '{"QPS":{"total":"3"}}');
  await writeFile(
    join(dir, dataset + '.csv'),
    'Performance Parameters,Stage,Average,N\nTTFT,total,0 ms,1\n',
  );
  await writeFile(
    join(dir, dataset + '_details.jsonl'),
    Buffer.alloc(13 * 1024 * 1024, 65),
  );
  await writeFile(
    join(dir, 'engine-window.json'),
    '{"status":"complete","window":{"load":{"mean":4}}}',
  );
  const { treeRef, indexRef } = await disk.captureIndexed(dir);
  await rm(dir, { recursive: true, force: true });
  const evidence = {
    id: 'task/one/performance',
    kind: 'native-result',
    integrity: 'complete',
    mediaType: 'application/vnd.rsi.file-tree+json',
    itemId: 'task',
    attemptId: 'one',
    artifactRef: treeRef,
  };
  const index = {
    ...evidence,
    id: evidence.id + '-index',
    mediaType: 'application/vnd.rsi.file-tree-index+json',
    artifactRef: indexRef,
  };
  const reads: string[] = [];
  let scans = 0;
  let totalOffset = 0;
  const query = new ObservationQueries(
    facts,
    {
      readJson: async (ref, limit) => {
        assert.notEqual(ref, treeRef, 'the entire tree must not be decoded');
        return disk.readJson(ref, limit);
      },
      readFileTreeMember: async (ref, member, limit) => {
        reads.push(member.path);
        if (member.path === dataset + '.json') totalOffset = member.offset;
        return disk.readFileTreeMember(ref, member, limit);
      },
      scanFileTree: async (ref, limit) => {
        scans++;
        return disk.scanFileTree(ref, limit);
      },
    },
    root,
  );
  for (const entries of [[evidence, index], [evidence]]) {
    await facts.write('measurements', 'm', {
      experimentId: 'exp',
      callId: 'c',
      ref: 'm',
      profile: { schemaId: 'measurement.aisbench/v1', artifactRef: profile },
      evidenceIndexRef: await disk.putJson({ entries }),
    });
    reads.length = 0;
    const summary = (await query.aisbench('exp', 'm'))![0]!;
    assert.equal(summary.source, 'archive');
    assert.deepEqual(summary.totals, { QPS: '3' });
    assert.deepEqual(summary.distribution.rows, [
      ['TTFT', 'total', '0 ms', '1'],
    ]);
    assert.deepEqual(reads, [dataset + '.json', dataset + '.csv']);
    const engine = (await query.aisbench(
      'exp',
      'm',
      'engine',
      'c1',
      summary.reportId,
    ))![0]!;
    assert.equal(engine.engineStatus, 'complete');
    assert.deepEqual(engine.engine.rows, [['load', '', '', '4', '', '']]);
    const requests = (await query.aisbench(
      'exp',
      'm',
      'requests',
      'c1',
      summary.reportId,
    ))![0]!;
    assert.match(
      requests.notes.join(' '),
      /details\.jsonl exceeds the dashboard display limit/,
    );
    assert.ok(!reads.includes(dataset + '_details.jsonl'));
    if (entries.length === 2) assert.equal(scans, 0);
    else assert.ok(scans > 0);
  }
  // The cached legacy index still authenticates each selected byte range.
  assert.ok(totalOffset > 0);
  const damaged = await open(
    join(disk.directory, treeRef.slice(9) + '.json'),
    'r+',
  );
  try {
    await damaged.write(Buffer.from('!'), 0, 1, totalOffset);
  } finally {
    await damaged.close();
  }
  const damagedSummary = (await query.aisbench('exp', 'm'))![0]!;
  assert.deepEqual(damagedSummary.totals, {});
  assert.match(
    damagedSummary.notes.join(' '),
    /work\.json could not be verified/,
  );
  assert.equal(damagedSummary.distribution.rows.length, 1);
});
