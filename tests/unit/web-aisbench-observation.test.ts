import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  const profile = await artifacts.putJson({ run: { runId: 'saved' } });
  await facts.write('measurements', 'm', {
    experimentId: 'mine',
    ref: 'm',
    callId: 'call',
    profile: { schemaId: 'measurement.aisbench/v1', artifactRef: profile },
  });
  const dir = join(
    root,
    'experiments/mine/calls/call/attempts/first/sdk/saved/c2',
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
  assert.deepEqual(detail.timings, [
    { index: 3, start: 0, firstToken: 0.5, end: 2 },
  ]);
  assert.deepEqual(detail.requests.rows, [['0', 'Failed', '4', '0']]);
  assert.deepEqual(detail.samples.rows, [['0', '0']]);
  assert.deepEqual(detail.engine.rows, [['active', '', '0', '0', '0', '1']]);
  assert.deepEqual(detail.notes, []);
  assert.ok(!JSON.stringify(detail).includes('private-payload'));
  await assert.rejects(query.aisbench('other', 'm'), /not found/);
  await writeFile(join(dir, report + '.json'), '{}');
  await rm(join(dir, report + '.csv'));
  await symlink(join(dir, 'files.json'), join(dir, report + '.csv'));
  const changed = (await query.aisbench('mine', 'm'))![0]!;
  assert.deepEqual(changed.totals, {});
  assert.deepEqual(changed.distribution.rows, []);
  assert.equal(changed.notes.length, 2);
  assert.deepEqual(changed.requests.rows, detail.requests.rows);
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
