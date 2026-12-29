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

import { useExperimentView, useSessionLabels } from './experiment-view';
import React from 'react';
import { type ExperimentOverview } from '../../api/observation-client';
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
  const labels = useSessionLabels();
  const {
    page: { candidates, measurements, details },
  } = useExperimentView();
  const usage = data.usage;
  const inference =
    !labels.isHarness && inferenceSummary(measurements, candidates);
  return (
    <div className="section-stack">
      {data.official ? (
        <section
          aria-label="Independent acceptance"
          className="overview-metrics"
        >
          <div>
            <span>Validation score</span>
            <strong>{data.official.score ?? 'Unavailable'}</strong>
          </div>
          <div>
            <span>Held-out test</span>
            <strong>{data.official.testScore ?? 'Unavailable'}</strong>
          </div>
          <div>
            <span>Acceptance status</span>
            <strong>{data.official.status}</strong>
          </div>
          <div>
            <span>Submitted candidate</span>
            <strong>{data.official.candidateRef ?? 'None'}</strong>
          </div>
        </section>
      ) : null}
      {inference ? (
        <InferenceReport
          id={data.id}
          resultReferences={details?.resultReferences}
          measurements={measurements}
          candidates={candidates}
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
            {labels.isHarness ? 'Evaluated sessions' : 'Candidate versions'}
          </span>
          <strong>
            {labels.isHarness
              ? new Set(
                  measurements
                    .map((item) => labels.harness(item.ref)?.session)
                    .filter(Boolean),
                ).size
              : candidates.length}
          </strong>
        </div>
        <div>
          <span>
            {usage?.evaluationRuns == null
              ? 'Measurement records'
              : 'Evaluation runs'}
          </span>
          <strong>{usage?.evaluationRuns ?? measurements.length}</strong>
        </div>
      </div>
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
