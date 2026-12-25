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

import { useCallRecords, useRoundLabels } from './round-labels';
import React from 'react';
import {
  type ExperimentOverview,
  parseDetails,
} from '../../api/observation-client';
import { useObservation } from './use-observation';
import { Feedback } from '../../components/observation-feedback';
import { recordedDuration } from './experiment-summary';
import { Card, CardContent, CardHeader } from '../../components/ui/card';
import { InferenceReport } from './inference-report';
import { inferenceSummary } from './inference-summary';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table';
export function Overview({
  data,
  children,
}: {
  data: ExperimentOverview;
  children?: React.ReactNode;
}): React.JSX.Element {
  const labels = useRoundLabels();
  const { candidates, measurements } = useCallRecords();
  const usage = data.usage;
  const inference = inferenceSummary(
    measurements.data?.items ?? [],
    candidates.data?.items ?? [],
  );
  const details = useObservation(
    inference && data.output ? `/${encodeURIComponent(data.id)}/details` : null,
    parseDetails,
    null,
  );
  return (
    <div className="section-stack">
      {data.official ? (
        <section aria-label="Official evaluation" className="overview-metrics">
          <div>
            <span>Official validation</span>
            <strong>{data.official.score}</strong>
          </div>
          <div>
            <span>Held-out test</span>
            <strong>{data.official.testScore ?? 'Pending'}</strong>
          </div>
          <div>
            <span>Accepted changes</span>
            <strong>{data.official.adoptionCount}</strong>
          </div>
          <div>
            <span>Pending validation</span>
            <strong>{data.official.pendingValidations}</strong>
          </div>
        </section>
      ) : null}
      {inference ? (
        <InferenceReport
          id={data.id}
          resultReferences={details.data?.resultReferences}
          result={data.output}
          measurements={measurements.data!.items}
          candidates={candidates.data?.items ?? []}
        />
      ) : null}
      <div className="overview-metrics">
        <div>
          <span>Duration</span>
          <strong>
            {recordedDuration(
              data.startedAt,
              data.finishedAt ??
                (data.status === 'running' ? data.observedAt : null),
            )}
          </strong>
        </div>
        <div>
          <span>
            {labels.isHarness ? 'Evaluated rounds' : 'Candidate versions'}
          </span>
          <strong>
            {labels.isHarness
              ? measurements.data
                ? new Set(
                    measurements.data.items
                      .map((item) => labels.harness(item.ref)?.round)
                      .filter(Boolean),
                  ).size
                : '—'
              : (candidates.data?.total ?? '—')}
          </strong>
        </div>
        <div>
          <span>
            {usage?.evaluationRuns == null
              ? 'Measurement records'
              : 'Evaluation runs'}
          </span>
          <strong>
            {usage?.evaluationRuns ?? measurements.data?.total ?? '—'}
          </strong>
        </div>
      </div>
      <Feedback {...candidates} loading={false} />
      <Feedback {...measurements} loading={false} />
      {inference ? null : children}
      <Card>
        <CardHeader>
          <h2>Resource usage</h2>
        </CardHeader>
        <CardContent>
          {usage && Object.keys(usage).length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Resource</TableHead>
                  <TableHead>Recorded usage</TableHead>
                  <TableHead>Configured limit</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {Object.entries(usage).map(([key, value]) => (
                  <TableRow key={key}>
                    <TableCell>
                      {(
                        {
                          evaluationRuns: 'Evaluations',
                          operations: 'Operations',
                        } as Record<string, string>
                      )[key] ?? key}
                    </TableCell>
                    <TableCell>
                      <strong>
                        {value.toLocaleString(undefined, {
                          maximumFractionDigits: 2,
                        })}
                      </strong>
                    </TableCell>
                    <TableCell>
                      {data.limits[key]?.toLocaleString(undefined, {
                        maximumFractionDigits: 2,
                      }) ?? 'Not specified'}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="empty-state">No usage has been recorded.</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
