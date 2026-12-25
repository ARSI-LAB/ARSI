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

import React, { useMemo, useState } from 'react';
import {
  parseMeasurement,
  parseMetricRecords,
  parseCallDetail,
} from '../../api/observation-client';
import { route } from '../../app/routing';
import {
  Feedback,
  Status,
  Pagination,
  Timestamp,
} from '../../components/observation-feedback';
import { Card, CardContent, CardHeader } from '../../components/ui/card';
import { cachedMeasurementLabels } from './round-labels';
import { evaluationPathLabel } from './round-label-model';
import { useObservation } from './use-observation';
import { recordedDuration } from './experiment-summary';
import { MeasurementReport } from './aisbench-report';
import { MeasurementDiagnostics } from './measurement-diagnostics';
import { ItemResults } from './item-results';

export function MeasurementDetail({
  id,
  reference,
  candidate,
}: {
  id: string;
  reference: string;
  candidate?: string;
}): React.JSX.Element {
  const path =
    '/' +
    encodeURIComponent(id) +
    '/measurements/' +
    encodeURIComponent(reference);
  const [offset, setOffset] = useState(0);
  const result = useObservation(path, parseMeasurement, null);
  const measurement = result.data;
  const matches =
    measurement && (!candidate || measurement.candidateRef === candidate);
  const taskRecords = useObservation(
    matches ? path + '/items?offset=' + offset + '&limit=50' : null,
    parseMetricRecords,
    null,
  );
  const labels = useMemo(
    () => cachedMeasurementLabels(id, reference),
    [id, reference],
  );
  const call = useObservation(
    !labels && matches
      ? '/' +
          encodeURIComponent(id) +
          '/calls/' +
          encodeURIComponent(measurement.callId)
      : null,
    parseCallDetail,
    null,
  );
  const evaluation =
    labels?.evaluation(reference) ??
    evaluationPathLabel(call.data?.path ?? '') ??
    reference;
  const candidateLabel =
    measurement &&
    (labels?.candidate(measurement.candidateRef) ?? measurement.candidateRef);
  const taskLabel = labels?.task(reference);
  return (
    <div className="section-stack measurement-page">
      <div className="section-heading">
        <h2>Measurement details</h2>
      </div>
      <p className="filter-note">
        <a className="text-link" href={route(id, 'measurements', candidate)}>
          Show all measurements
        </a>
      </p>
      <Feedback {...result} />
      {measurement && !matches && (
        <p className="empty-state">
          The linked measurement is outside the selected candidate filter.
        </p>
      )}
      {matches && (
        <Card key={measurement.ref} className="measurement-detail">
          <CardHeader>
            <div className="section-heading">
              <h3 title={measurement.ref}>{evaluation}</h3>
              <Status value={measurement.status} />
            </div>
            {taskLabel ? (
              <p className="muted harness-task-label">{taskLabel}</p>
            ) : null}
            <dl className="measurement-context">
              <div>
                <dt>Candidate</dt>
                <dd>
                  <a
                    className="text-link"
                    href={route(id, 'candidates', measurement.candidateRef)}
                  >
                    {candidateLabel}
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
              <>
                <ItemResults
                  measurementRef={measurement.ref}
                  records={taskRecords.data.items}
                  aggregate={
                    taskRecords.data.total === 1 ? measurement : undefined
                  }
                />
                {taskRecords.data.total > 50 && (
                  <Pagination
                    page={taskRecords.data}
                    offset={offset}
                    setOffset={setOffset}
                  />
                )}
              </>
            ) : null}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
