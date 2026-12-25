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

import { measurementMetricValue } from './measurement-metrics';
import { primaryMetric, metricLabel } from './measurement-score';
import type { MetricObservation } from '../../api/observation-client';
import { useCallRecords, useRoundLabels } from './round-labels';
import React, { useState } from 'react';
import { useRoute, replaceRouteSelection } from '../../app/use-route';
import { route } from '../../app/routing';
import {
  Pagination,
  Status,
  Timestamp,
} from '../../components/observation-feedback';
import { Card, CardContent } from '../../components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table';
function metricKey(metric: MetricObservation): string {
  return JSON.stringify([metric.name, metric.unit, metric.definitionRef]);
}

export function Measurements({
  id,
  candidate,
  policyRef,
}: {
  id: string;
  policyRef?: string | null;
  candidate?: string;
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
  const stageName = (ref: string): string => labels.stage(ref, policyRef);
  const requestedOffset = useRoute().offset ?? 0;
  const setOffset = (offset: number): void => replaceRouteSelection({ offset });
  const { measurements: result } = useCallRecords();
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
        (!candidate || item.candidateRef === candidate) &&
        (!round || roundName(item.ref) === round) &&
        (!stage || stageName(item.ref) === stage),
    ) ?? [];
  const offset = requestedOffset < matching.length ? requestedOffset : 0;
  const visible = matching.slice(offset, offset + 50);
  return (
    <div className="section-stack measurement-page">
      <div className="section-heading">
        <div>
          <h2>Measurements</h2>
        </div>
        {candidate ? (
          <a href={route(id, 'measurements')} className="quiet-button">
            Clear candidate filter
          </a>
        ) : null}
      </div>
      {candidate ? (
        <p className="filter-note">
          Candidate:{' '}
          <code title={candidate}>{labels.candidate(candidate)}</code>
        </p>
      ) : null}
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
      {result.data && (result.data.items.length || !result.error) ? (
        <>
          {matching.length === 0 ? (
            <Card>
              <CardContent>
                <p className="empty-state">
                  {`No measurements recorded${candidate ? ' for this candidate' : ''}.`}
                </p>
              </CardContent>
            </Card>
          ) : (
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
