import { MeasurementReport } from './aisbench-report';
import { measurementMetricValue } from './measurement-metrics';
import { MeasurementDiagnostics } from './measurement-diagnostics';
import { ItemResults } from './item-results';
import { primaryMetric, metricLabel } from './measurement-score';
import { recordedDuration } from './experiment-summary';
import type { MetricObservation } from '../../api/observation-client';
import { useCallRecords, useRoundLabels } from './round-labels';
import React, { useState } from 'react';
import { useRoute, replaceRouteSelection } from '../../app/use-route';
import { parseMetricRecords } from '../../api/observation-client';
import { route } from '../../app/routing';
import {
  Feedback,
  Pagination,
  Status,
  Timestamp,
} from '../../components/observation-feedback';
import { Card, CardContent, CardHeader } from '../../components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table';
import { useAllObservations } from './use-observation';
function metricKey(metric: MetricObservation): string {
  return JSON.stringify([metric.name, metric.unit, metric.definitionRef]);
}

export function Measurements({
  id,
  candidate,
  measurement: selected,
}: {
  id: string;
  candidate?: string;
  measurement?: string;
}): React.JSX.Element {
  const labels = useRoundLabels();
  const [round, setRound] = useState('');
  const [allMetrics, setAllMetrics] = useState(false);
  const [stage, setStage] = useState('');
  const roundName = (ref: string): string =>
    labels
      .evaluation(ref)
      .replace('Baseline evaluation', 'Baseline')
      .split(' · ')[0]!;
  const stageName = (ref: string): string => {
    const phase = labels.harness(ref);
    if (phase) return phase.variant;
    const label = labels.evaluation(ref);
    return /Training/.test(label)
      ? 'Optimization set'
      : /Validation/.test(label)
        ? 'Validation set'
        : /Final test/.test(label)
          ? 'Final test'
          : 'Other';
  };
  const requestedOffset = useRoute().offset ?? 0;
  const setOffset = (offset: number): void => replaceRouteSelection({ offset });
  const { measurements: result } = useCallRecords();
  const taskRecords = useAllObservations(
    selected ? `/${encodeURIComponent(id)}/metric-observations` : null,
    parseMetricRecords,
  );
  const metrics = result.data?.items.flatMap((item) => item.metrics) ?? [];
  const primary = primaryMetric(metrics);
  const columns = [
    ...new Map(
      [...(primary ? [primary] : []), ...metrics].map((m) => [metricKey(m), m]),
    ).values(),
  ];
  const summaryColumns = columns.filter(
    (m) =>
      m.name === primary?.name ||
      (primary?.name === 'outputThroughput' &&
        ['tpotP90', 'ttftP90'].includes(m.name)),
  );
  const shown = allMetrics ? columns : summaryColumns;
  const rounds = [
    ...new Set(result.data?.items.map((item) => roundName(item.ref))),
  ];
  const stages = [
    ...new Set(result.data?.items.map((item) => stageName(item.ref))),
  ];
  const matching =
    result.data?.items.filter(
      (item) =>
        (!selected || item.ref === selected) &&
        (!candidate || item.candidateRef === candidate) &&
        (selected || !round || roundName(item.ref) === round) &&
        (selected || !stage || stageName(item.ref) === stage),
    ) ?? [];
  const offset = requestedOffset < matching.length ? requestedOffset : 0;
  const visible = matching.slice(offset, offset + 50);
  return (
    <div className="section-stack measurement-page">
      <div className="section-heading">
        <div>
          <h2>{selected ? 'Measurement details' : 'Measurements'}</h2>
        </div>
        {candidate ? (
          <a href={route(id, 'measurements')} className="quiet-button">
            Clear candidate filter
          </a>
        ) : null}
      </div>
      {selected ? (
        <p className="filter-note">
          <a className="text-link" href={route(id, 'measurements', candidate)}>
            Show all measurements
          </a>
        </p>
      ) : null}
      {candidate ? (
        <p className="filter-note">
          Candidate:{' '}
          <code title={candidate}>{labels.candidate(candidate)}</code>
        </p>
      ) : null}
      {!selected ? (
        <div className="chart-controls measurement-filters">
          <label>
            Round{' '}
            <select
              value={round}
              onChange={(event) => {
                setRound(event.target.value);
                setOffset(0);
              }}
            >
              <option value="">All rounds</option>
              {rounds.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
          {stages.length > 1 && (
            <label>
              {labels.isHarness ? 'Version' : 'Evaluation set'}{' '}
              <select
                value={stage}
                onChange={(event) => {
                  setStage(event.target.value);
                  setOffset(0);
                }}
              >
                <option value="">
                  {labels.isHarness ? 'All versions' : 'All sets'}
                </option>
                {stages.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            </label>
          )}
          {columns.length > summaryColumns.length && (
            <fieldset className="metric-switch">
              <legend>Metric columns</legend>
              <div>
                <button
                  type="button"
                  aria-pressed={!allMetrics}
                  onClick={() => setAllMetrics(false)}
                >
                  Key metrics
                </button>
                <button
                  type="button"
                  aria-pressed={allMetrics}
                  onClick={() => setAllMetrics(true)}
                >
                  All metrics ({columns.length})
                </button>
              </div>
            </fieldset>
          )}
        </div>
      ) : null}
      <Feedback {...result} />
      {result.data ? (
        <>
          {matching.length === 0 ? (
            <Card>
              <CardContent>
                <p className="empty-state">
                  {selected
                    ? 'The linked measurement is not in the recorded measurements.'
                    : `No measurements recorded${candidate ? ' for this candidate' : ''}.`}
                </p>
              </CardContent>
            </Card>
          ) : !selected ? (
            <Table className="measurement-comparison">
              <TableHeader>
                <TableRow>
                  <TableHead>Evaluation</TableHead>
                  <TableHead>
                    {labels.isHarness ? 'Version' : 'Candidate'}
                  </TableHead>
                  {labels.isHarness ? <TableHead>Task</TableHead> : null}
                  {shown.map((m) => (
                    <TableHead
                      key={metricKey(m)}
                      className="metric-column"
                      title={m.description}
                    >
                      {metricLabel(m)}
                      {columns.filter(
                        (other) => metricLabel(other) === metricLabel(m),
                      ).length > 1 && (
                        <small>
                          {m.name} · {m.definitionRef.slice(-8)}
                        </small>
                      )}
                    </TableHead>
                  ))}
                  <TableHead>Status</TableHead>
                  <TableHead>Coverage</TableHead>
                  <TableHead>Finished</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((measurement) => (
                  <TableRow key={measurement.ref}>
                    <TableCell>
                      <a
                        className="text-link"
                        title={measurement.ref}
                        href={route(id, 'measurements', undefined, undefined, {
                          measurement: measurement.ref,
                        })}
                      >
                        {labels.evaluation(measurement.ref)}
                      </a>
                    </TableCell>
                    <TableCell>
                      <span>
                        {labels.isHarness
                          ? (labels.harness(measurement.ref)?.variant ??
                            labels.candidate(measurement.candidateRef))
                          : labels.candidate(measurement.candidateRef)}
                      </span>
                    </TableCell>
                    {labels.isHarness ? (
                      <TableCell>
                        {labels
                          .task(measurement.ref)
                          ?.replace(/^workbuddy\//, '') ?? '—'}
                      </TableCell>
                    ) : null}
                    {shown.map((column) => {
                      const match = measurement.metrics.find(
                        (m) => metricKey(m) === metricKey(column),
                      );
                      return (
                        <TableCell
                          key={metricKey(column)}
                          className="metric-column"
                        >
                          {measurement.status !== 'succeeded' || !match ? (
                            '—'
                          ) : match.status === 'available' ? (
                            measurementMetricValue(match)
                          ) : (
                            <span
                              className="muted"
                              title={match.reason ?? undefined}
                            >
                              Unavailable
                            </span>
                          )}
                        </TableCell>
                      );
                    })}
                    <TableCell>
                      <Status value={measurement.status} />
                    </TableCell>
                    <TableCell>{measurement.coverage}</TableCell>
                    <TableCell>
                      <Timestamp value={measurement.finishedAt} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            visible.map((measurement) => (
              <Card key={measurement.ref} className="measurement-detail">
                <CardHeader>
                  <div className="section-heading">
                    <h3 title={measurement.ref}>
                      {labels.evaluation(measurement.ref)}
                    </h3>
                    <Status value={measurement.status} />
                  </div>
                  {labels.task(measurement.ref) ? (
                    <p className="muted harness-task-label">
                      {labels.task(measurement.ref)}
                    </p>
                  ) : null}
                  <dl className="measurement-context">
                    <div>
                      <dt>Candidate</dt>
                      <dd>
                        <a
                          className="text-link"
                          href={route(
                            id,
                            'candidates',
                            measurement.candidateRef,
                          )}
                        >
                          {labels.candidate(measurement.candidateRef)}
                        </a>
                      </dd>
                    </div>
                    <div>
                      <dt>Evaluation call</dt>
                      <dd>
                        <a
                          className="text-link"
                          href={route(id, 'calls', undefined, undefined, {
                            call: measurement.callId,
                          })}
                        >
                          View call →
                        </a>
                      </dd>
                    </div>
                    <div>
                      <dt>Coverage</dt>
                      <dd>{measurement.coverage}</dd>
                    </div>
                    <div>
                      <dt>Started</dt>
                      <dd>
                        <Timestamp value={measurement.startedAt} />
                      </dd>
                    </div>
                    <div>
                      <dt>Duration</dt>
                      <dd>
                        {recordedDuration(
                          measurement.startedAt,
                          measurement.finishedAt,
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt>Finished</dt>
                      <dd>
                        <Timestamp value={measurement.finishedAt} />
                      </dd>
                    </div>
                  </dl>
                  <details className="measurement-identifiers">
                    <summary>Record identifiers</summary>
                    <dl className="facts">
                      <dt>Measurement</dt>
                      <dd>
                        <code>{measurement.ref}</code>
                      </dd>
                      <dt>Comparison key</dt>
                      <dd>
                        {measurement.comparisonKey ??
                          'Unknown — comparability not established'}
                      </dd>
                    </dl>
                  </details>
                </CardHeader>
                <CardContent>
                  <MeasurementReport id={id} measurement={measurement} />
                  <MeasurementDiagnostics
                    id={id}
                    diagnosticsRef={measurement.diagnosticsRef}
                  />
                  <h3>Item results</h3>
                  <Feedback {...taskRecords} />
                  {taskRecords.data ? (
                    <ItemResults
                      measurementRef={measurement.ref}
                      records={taskRecords.data.items}
                      aggregate={measurement}
                    />
                  ) : null}
                </CardContent>
              </Card>
            ))
          )}
          <Pagination
            page={{
              items: visible,
              total: matching.length,
              nextOffset: offset + 50 < matching.length ? offset + 50 : null,
            }}
            offset={offset}
            setOffset={setOffset}
          />
        </>
      ) : null}
    </div>
  );
}
