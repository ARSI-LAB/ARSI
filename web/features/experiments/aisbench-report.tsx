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

import React, { lazy, Suspense, useState } from 'react';
import { ChartBoundary } from '../../components/chart-boundary';
import type {
  AisbenchObservation,
  NativeDataTable,
  RequestTiming,
} from '../../../src/contracts/aisbench-observation';
import {
  parseAisbench,
  type MeasurementSummary,
} from '../../api/observation-client';
import { MeasurementMetrics } from './measurement-metrics';
import { nativeMetricCoverage } from './aisbench-metric-coverage';
import { Feedback } from '../../components/observation-feedback';
import {
  Table,
  TableHead,
  TableHeader,
  TableRow,
  TableBody,
  TableCell,
} from '../../components/ui/table';
import { useObservation } from './use-observation';

function seriesLabel(label: string): string {
  const series = /^vllm:([^{}]+)\{([^}]+)\}$/.exec(label);
  if (!series) return label;
  const engine = /\bengine="([^"]+)"/.exec(series[2]!);
  const labels: Record<string, string> = {
    kv_cache_usage_perc: 'KV cache utilization (0–1)',
    num_requests_running: 'Running requests',
    num_requests_waiting: 'Waiting requests',
  };
  const metric = series[1]!;
  return engine
    ? (labels[metric] ?? metric.replaceAll('_', ' ')) + ' · engine ' + engine[1]
    : label;
}

function DataGrid({
  data,
  label,
  timeline,
}: {
  timeline?: (index: number) => React.ReactNode;
  data: NativeDataTable;
  label: string;
}): React.JSX.Element {
  const [offset, setOffset] = useState(0);
  const start = offset < data.rows.length ? offset : 0;
  if (!data.rows.length)
    return <p className="muted">No {label.toLowerCase()} recorded.</p>;
  return (
    <>
      <Table aria-label={label} className="native-grid">
        <TableHeader>
          <TableRow>
            {timeline && <TableHead>Request timeline</TableHead>}
            {data.columns.map((col, i) => (
              <TableHead key={i} title={col}>
                {seriesLabel(col)}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.rows.slice(start, start + 25).map((row, i) => (
            <TableRow key={start + i}>
              {timeline && <TableCell>{timeline(start + i)}</TableCell>}
              {row.map((value, j) => (
                <TableCell key={j} title={value}>
                  {seriesLabel(value) || '—'}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {data.rows.length > 25 && (
        <div className="native-paging">
          <span>
            {start + 1}–{Math.min(start + 25, data.rows.length)} of{' '}
            {data.rows.length}
          </span>
          <button
            className="quiet-button"
            disabled={!start}
            onClick={() => setOffset(start - 25)}
          >
            Previous
          </button>
          <button
            className="quiet-button"
            disabled={start + 25 >= data.rows.length}
            onClick={() => setOffset(start + 25)}
          >
            Next
          </button>
        </div>
      )}
    </>
  );
}

const EngineSamplePlot = lazy(() => import('./charts/engine-sample-plot'));
function EngineSamples({ data }: { data: NativeDataTable }): React.JSX.Element {
  const [choice, setChoice] = useState('');
  const [showTable, setShowTable] = useState(false);
  const names = data.columns.slice(1);
  const name = names.includes(choice)
    ? choice
    : (names.find((n) => n.startsWith('vllm:num_requests_waiting{')) ??
      names[0]);
  const col = name ? data.columns.indexOf(name) : -1;
  const first = data.rows.find((row) => row[0])?.[0];
  const points = data.rows
    .filter((row) => row[0])
    .map((row) => ({
      seconds: Math.round((Number(row[0]) - Number(first)) * 1000) / 1000,
      value: row[col] ? Number(row[col]) : null,
    }));
  return (
    <>
      {name && (
        <button
          type="button"
          className="quiet-button"
          onClick={() => setShowTable(!showTable)}
        >
          {showTable ? 'Show chart' : 'Show sample table'}
        </button>
      )}
      {name && !showTable && (
        <>
          <label className="native-series-select">
            Engine series
            <select value={name} onChange={(e) => setChoice(e.target.value)}>
              {names.map((n) => (
                <option key={n} value={n}>
                  {seriesLabel(n)}
                </option>
              ))}
            </select>
          </label>
          <ChartBoundary>
            <Suspense fallback={<p role="status">Loading chart…</p>}>
              <EngineSamplePlot label={seriesLabel(name)} points={points} />
            </Suspense>
          </ChartBoundary>
        </>
      )}
      {(showTable || !name) && <DataGrid label="Engine samples" data={data} />}
    </>
  );
}
const latencyNames: Record<string, string> = {
  TTFT: 'Time to first token',
  TPOT: 'Time per output token',
  E2EL: 'End-to-end latency',
  ITL: 'Inter-token latency',
};

function RunOverview({
  report,
}: {
  report: AisbenchObservation;
}): React.JSX.Element {
  const { totals } = report;
  const group = (title: string, keys: string[]): React.JSX.Element | null => {
    const entries = keys.filter((k) => k in totals);
    return entries.length ? (
      <section>
        <h4>{title}</h4>
        <dl className="native-totals">
          {entries.map((key) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd>{totals[key] || '—'}</dd>
            </div>
          ))}
        </dl>
      </section>
    ) : null;
  };
  const throughput = [
    'Output Token Throughput',
    'Input Token Throughput',
    'Total Token Throughput',
    'Request Throughput',
    'Prefill Token Throughput',
  ];
  const volume = [
    'Total Requests',
    'Success Requests',
    'Failed Requests',
    'Benchmark Duration',
    'Concurrency',
    'Max Concurrency',
    'Total Input Tokens',
    'Total Generated Tokens',
  ];
  return (
    <div className="run-overview">
      {group('Throughput', throughput)}
      {group('Workload and completion', volume)}
      {group(
        'Additional reported metrics',
        Object.keys(totals).filter(
          (k) => !throughput.includes(k) && !volume.includes(k),
        ),
      )}
      {!Object.keys(totals).length && (
        <p className="muted">No summary statistics available.</p>
      )}
    </div>
  );
}

function RequestTimeline({
  timings,
}: {
  timings: RequestTiming[];
}): React.JSX.Element {
  const [order, setOrder] = useState('ttft');
  if (!timings.length)
    return (
      <p className="muted">
        Request timing was unavailable in the collected plot.
      </p>
    );
  const elapsed = (t: RequestTiming): number =>
    order === 'ttft'
      ? t.firstToken - t.start
      : order === 'decode'
        ? t.end - t.firstToken
        : t.end - t.start;
  const sorted = [...timings].sort(
    (a, b) => elapsed(b) - elapsed(a) || a.index - b.index,
  );
  const max = timings.reduce((peak, t) => Math.max(peak, t.end), 0) || 1;
  const seconds = (s: number): string => s.toFixed(3);
  return (
    <section>
      <div className="native-timeline-heading">
        <h4>Request timeline</h4>
        <label>
          Order by
          <select
            value={order}
            onChange={(event) => setOrder(event.target.value)}
          >
            <option value="ttft">Longest time to first token</option>
            <option value="decode">Longest decode</option>
            <option value="e2e">Longest end-to-end latency</option>
          </select>
        </label>
      </div>
      <p className="muted">
        Times are relative to the first request. Indices come from the AISBench
        plot. The outcomes file uses separate request IDs.
      </p>
      <div className="native-waterfall">
        <p className="native-legend">
          <span>Time to first token</span> · <span>Decode</span> · 0–
          {seconds(max)} s
        </p>
        <DataGrid
          key={order}
          label="Request timings in seconds"
          timeline={(i) => {
            const t = sorted[i]!;
            return (
              <div className="native-track" aria-hidden="true">
                <i
                  style={{
                    left: (t.start / max) * 100 + '%',
                    width: ((t.firstToken - t.start) / max) * 100 + '%',
                  }}
                />
                <i
                  style={{
                    left: (t.firstToken / max) * 100 + '%',
                    width: ((t.end - t.firstToken) / max) * 100 + '%',
                  }}
                />
              </div>
            );
          }}
          data={{
            columns: [
              'Plot index',
              'Start (s)',
              'TTFT (s)',
              'Decode (s)',
              'End-to-end (s)',
            ],
            rows: sorted.map((t) => [
              String(t.index),
              seconds(t.start),
              seconds(t.firstToken - t.start),
              seconds(t.end - t.firstToken),
              seconds(t.end - t.start),
            ]),
          }}
        />
      </div>
    </section>
  );
}

function RequestOutcomes({
  data,
}: {
  data: NativeDataTable;
}): React.JSX.Element {
  const first = data.rows[0];
  if (
    !first ||
    data.rows.length < 2 ||
    first.length !== 4 ||
    !data.rows.every(
      (r) =>
        r.length === 4 &&
        r[1] === first[1] &&
        r[2] === first[2] &&
        r[3] === first[3],
    )
  )
    return <DataGrid label="Request outcomes" data={data} />;
  return (
    <>
      <DataGrid
        label="Request outcomes"
        data={{
          columns: [
            'Requests',
            ...data.columns
              .slice(1)
              .map((name, i) => (i === 0 ? name : name + ' per request')),
          ],
          rows: [[String(data.rows.length), ...first.slice(1)]],
        }}
      />
      <details>
        <summary>Request IDs</summary>
        <p className="native-request-ids">
          {data.rows.map((r) => r[0] || '—').join(', ')}
        </p>
      </details>
    </>
  );
}

const sections = ['Overview', 'Distributions', 'Requests', 'Engine'] as const;
function ReportDetail({
  reports,
  path,
}: {
  path: string;
  reports: AisbenchObservation[];
}): React.JSX.Element {
  const [dataset, setDataset] = useState('');
  const overview = reports.find((r) => r.reportId === dataset) ?? reports[0]!;
  const [requestedSection, setSection] =
    useState<(typeof sections)[number]>('Overview');
  const section = overview.report ? requestedSection : 'Engine';
  const detailSection = section === 'Requests' || section === 'Engine';
  const query = useObservation(
    detailSection
      ? path +
          '&' +
          new URLSearchParams({
            section: section.toLowerCase(),
            workload: overview.workload,
            ...(section === 'Requests' ? { report: overview.reportId! } : {}),
          }).toString()
      : null,
    parseAisbench,
    null,
  );
  const detail = query.data?.[0];
  const active = detailSection ? detail : overview;
  const r = active ?? overview;
  return (
    <section className="native-report">
      <header>
        <div>
          <h3>AISBench performance</h3>
          <p>
            {section !== 'Engine' &&
              overview.report &&
              overview.report.split('/').at(-1) + ' · '}
            Concurrency target {overview.workload.slice(1)}
          </p>
        </div>
        {active?.source === 'archive' && (
          <p className="muted">
            Archived performance evidence · verified against the recorded
            artifact.
          </p>
        )}
        {active?.source === 'local' && (
          <p className="muted">
            Local SDK copy · matched to the saved attempt and checked against
            the local manifest.
          </p>
        )}
      </header>
      {!overview.report && (
        <p className="muted">
          No dataset report was collected for this workload.
        </p>
      )}
      {reports.length > 1 && section !== 'Engine' && (
        <label>
          Dataset{' '}
          <select
            value={overview.reportId}
            onChange={(e) => setDataset(e.target.value)}
          >
            {reports.map((r) => (
              <option key={r.reportId} value={r.reportId}>
                {r.report}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="native-sections" role="group" aria-label="Report section">
        {sections
          .filter((name) => overview.report || name === 'Engine')
          .map((name) => (
            <button
              type="button"
              aria-pressed={section === name}
              key={name}
              onClick={() => setSection(name)}
            >
              {name}
            </button>
          ))}
      </div>
      {section === 'Overview' && <RunOverview report={r} />}
      {section === 'Distributions' && (
        <>
          <h4>Latency, token counts and per-request throughput</h4>
          <DataGrid
            label="Distributions"
            data={{
              columns: r.distribution.columns,
              rows: r.distribution.rows.map(([name, ...rest]) => [
                name && Object.hasOwn(latencyNames, name)
                  ? latencyNames[name] + ' (' + name + ')'
                  : (name ?? ''),
                ...rest,
              ]),
            }}
          />
        </>
      )}
      {detailSection && <Feedback {...query} />}
      {section === 'Requests' && detail?.report && (
        <>
          <RequestTimeline timings={r.timings} />
          <h4>Request outcomes</h4>
          <RequestOutcomes data={r.requests} />
        </>
      )}
      {section === 'Engine' && detail?.source && (
        <>
          <h4>Engine load during the benchmark</h4>
          {r.engineStatus && (
            <p className="muted">
              Sampling window · {r.engineStatus}
              {r.engineStatus === 'partial'
                ? '. Statistics cover recorded samples only. Gaps indicate missing observations.'
                : ''}
            </p>
          )}
          <EngineSamples data={r.samples} />
          <h4>Per-engine statistics</h4>
          <DataGrid label="Engine window" data={r.engine} />
        </>
      )}
      {active && active.notes.length > 0 && (
        <details>
          <summary>Unavailable evidence ({r.notes.length})</summary>
          {r.notes.map((note) => (
            <p key={note} className="muted">
              {note}
            </p>
          ))}
        </details>
      )}
    </section>
  );
}

export function MeasurementReport({
  id,
  measurement,
}: {
  id: string;
  measurement: MeasurementSummary;
}): React.JSX.Element | null {
  const path =
    '/' +
    encodeURIComponent(id) +
    '/aisbench?measurement=' +
    encodeURIComponent(measurement.ref);
  const enabled = measurement.profileSchemaId === 'measurement.aisbench/v1';
  const query = useObservation(enabled ? path : null, parseAisbench, null);
  const reports = query.data ?? [];
  const workloads = new Map<string, AisbenchObservation[]>();
  for (const r of reports) {
    const group = workloads.get(r.workload);
    if (group) group.push(r);
    else workloads.set(r.workload, [r]);
  }
  const unique = reports.length === 1 ? reports[0] : undefined;
  const remaining = [];
  const nativeOnly = [];
  for (const metric of measurement.metrics) {
    const coverage = unique ? nativeMetricCoverage(unique, metric) : 'distinct';
    if (coverage === 'distinct') remaining.push(metric);
    if (coverage === 'native-only') nativeOnly.push(metric);
  }
  return (
    <>
      {enabled && <Feedback {...query} />}
      {enabled && query.data?.length === 0 && (
        <p className="muted">
          The native AISBench report is unavailable for this measurement.
        </p>
      )}
      {[...workloads].map(([workload, group]) =>
        group.some((r) => r.report || r.hasEngine) ? (
          <ReportDetail path={path} key={workload} reports={group} />
        ) : (
          <p role="status" key={workload}>
            {group.flatMap((r) => r.notes).join(' ')}
          </p>
        ),
      )}
      {measurement.status !== 'succeeded' ? (
        <p className="muted">No valid score recorded.</p>
      ) : (
        (remaining.length > 0 ||
          (!reports.length && !measurement.metrics.length)) && (
          <>
            <h3>
              {reports.length
                ? 'Additional ARSI metrics'
                : 'ARSI aggregate metrics'}
            </h3>
            <MeasurementMetrics metrics={remaining} />
          </>
        )
      )}
      {nativeOnly.length > 0 && (
        <details>
          <summary>Measurement sources</summary>
          <ul>
            {nativeOnly.map((m) => (
              <li key={m.definitionRef}>
                {m.name} · AISBench report only
                {m.reason ? ' · ' + m.reason : ''}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
