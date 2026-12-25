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

import { HarnessResults } from './harness-results';
import { useRoundLabels, useCallRecords } from './round-labels';
import React from 'react';
import {
  parseDetails,
  type ExperimentDetails,
} from '../../api/observation-client';
import { route } from '../../app/routing';
import { scoreLabel } from './record-identifiers';
import {
  Feedback,
  Preview,
  Status,
} from '../../components/observation-feedback';
import { Card, CardContent, CardHeader } from '../../components/ui/card';
import { finalResults } from './final-results';
import { comparableBaseline } from './experiment-summary';
import { useObservation } from './use-observation';
import { InferenceReport } from './inference-report';
import { inferenceSummary } from './inference-summary';
import { Measurements } from './measurements';
import { metricValue, primaryMetric } from './measurement-score';

export function DegradedResult({
  outputUnavailableReason,
  partialOutput,
}: Pick<
  ExperimentDetails,
  'outputUnavailableReason' | 'partialOutput'
>): React.JSX.Element {
  return (
    <Card>
      <CardHeader>
        <h2>Final result unavailable</h2>
      </CardHeader>
      <CardContent className="section-stack">
        {outputUnavailableReason ? <p>{outputUnavailableReason}</p> : null}
        {partialOutput ? (
          <Preview label="Partial result" value={partialOutput} />
        ) : null}
      </CardContent>
    </Card>
  );
}

export function Results({
  id,
  status,
}: {
  id: string;
  status: string;
}): React.JSX.Element {
  const labels = useRoundLabels();
  const records = useCallRecords();
  const candidates = records.candidates;
  const details = useObservation(
    `/${encodeURIComponent(id)}/details`,
    parseDetails,
  );
  const references = details.data?.resultReferences ?? [];
  const measurements = records.measurements;
  const final = finalResults(references, measurements.data?.items ?? []);
  const metricKey = (metric: { name: string; unit: string }): string =>
    JSON.stringify([metric.name, metric.unit]);
  const preferred = primaryMetric(
    final.scores.flatMap(({ measurement }) => measurement.metrics),
  );
  const activeMetric = preferred ? metricKey(preferred) : undefined;
  const degraded =
    status === 'degraded' && details.data ? (
      <DegradedResult {...details.data} />
    ) : null;
  if (!records.calls.data)
    return (
      <>
        {degraded}
        <Feedback {...records.calls} />
      </>
    );
  if (
    inferenceSummary(
      measurements.data?.items ?? [],
      candidates.data?.items ?? [],
    )
  )
    return (
      <div className="section-stack">
        <Feedback {...details} />
        <Feedback {...measurements} />
        <Feedback {...candidates} />
        {degraded}
        <InferenceReport
          id={id}
          measurements={measurements.data!.items}
          candidates={candidates.data?.items ?? []}
          resultReferences={references}
          result={details.data?.result}
        />
      </div>
    );
  if (labels.isHarness)
    return (
      <div className="section-stack">
        <Feedback {...details} />
        <Feedback {...measurements} />
        {degraded}
        {measurements.data && details.data ? (
          <HarnessResults
            id={id}
            measurements={measurements.data.items}
            references={references}
          />
        ) : null}
      </div>
    );
  return (
    <div className="section-stack policy-results">
      <div className="results-heading">
        <div>
          <h2>Saved results</h2>
          <p>Review returned candidates and recorded evaluation metrics.</p>
        </div>
      </div>
      <Feedback {...details} />
      {details.data ? (
        !details.data.result ? (
          (degraded ?? (
            <p className="empty-state">
              {['succeeded', 'degraded', 'failed', 'cancelled'].includes(status)
                ? 'No final result was recorded.'
                : 'No final result is recorded yet.'}{' '}
              Recorded evaluations are shown below.
            </p>
          ))
        ) : (
          <>
            <Card>
              <CardHeader>
                <h2>{labels.isHarness ? 'Task deliveries' : 'Final result'}</h2>
              </CardHeader>
              <CardContent className="section-stack">
                <div className="overview-metrics">
                  <div>
                    <span>Generated candidates</span>
                    <strong>
                      {candidates.data
                        ? candidates.data.items.filter(
                            (candidate) => candidate.parentRef !== null,
                          ).length
                        : '—'}
                    </strong>
                  </div>
                  <div>
                    <span>
                      {final.candidates.length > 1
                        ? labels.isHarness
                          ? 'Delivered candidates'
                          : 'Final candidates'
                        : labels.isHarness
                          ? 'Delivered candidate'
                          : 'Final candidate'}
                    </span>
                    {measurements.loading ? (
                      <span>Loading…</span>
                    ) : (
                      final.candidates.map((candidate) => (
                        <span key={candidate}>
                          {labels.candidate(candidate)}
                        </span>
                      ))
                    )}
                  </div>
                </div>
                <Feedback {...candidates} />
                <Feedback {...measurements} />
                {!final.candidates.length && !measurements.loading ? (
                  <p className="empty-state">
                    No final candidate reference is available in the saved
                    output.
                  </p>
                ) : null}
              </CardContent>
            </Card>
            <Card>
              <CardContent className="section-stack">
                <div className="result-stats">
                  {final.scores.map(({ measurement }) => {
                    const metric = measurement.metrics.find(
                      (item) => metricKey(item) === activeMetric,
                    );
                    const baseline = metric
                      ? comparableBaseline(
                          measurement,
                          metric,
                          measurements.data?.items ?? [],
                          candidates.data?.items ?? [],
                        )
                      : null;
                    const baselineValue = baseline?.values.value;
                    const finalValue = metric
                      ? metricValue(measurement, metric)
                      : null;
                    const delta =
                      typeof finalValue === 'number' &&
                      typeof baselineValue === 'number'
                        ? finalValue - baselineValue
                        : null;
                    return (
                      <div
                        key={measurement.ref}
                        className="final-score-summary"
                      >
                        <div className="section-heading">
                          <h3>
                            {labels
                              .evaluation(measurement.ref)
                              .replace(' · Validation', ' · Validation set')
                              .replace(' · Training', ' · Optimization set')}
                          </h3>
                          {measurement.status !== 'succeeded' ? (
                            <Status value={measurement.status} />
                          ) : null}
                        </div>
                        {labels.task(measurement.ref) ? (
                          <p className="muted harness-task-label">
                            {labels.task(measurement.ref)}
                          </p>
                        ) : null}
                        <div className="final-score-metrics">
                          <div className="final-score-main">
                            <span>
                              {metric?.name === 'meanReward'
                                ? 'Average score'
                                : (metric?.name ?? 'Final score')}
                            </span>
                            <strong>
                              {finalValue == null
                                ? '—'
                                : scoreLabel(finalValue)}
                            </strong>
                          </div>
                          <div>
                            <span>Baseline</span>
                            <strong>
                              {baselineValue == null
                                ? '—'
                                : scoreLabel(baselineValue)}
                            </strong>
                          </div>
                          <div>
                            <span>Change</span>
                            <strong>
                              {delta == null
                                ? '—'
                                : `${delta > 0 ? '+' : ''}${scoreLabel(delta)}`}
                            </strong>
                          </div>
                        </div>
                        {metric && metric.status !== 'available' ? (
                          <p className="muted">
                            {metric.reason ?? metric.status}
                          </p>
                        ) : null}
                        {measurement.status === 'succeeded' &&
                        metric?.status === 'available' &&
                        finalValue == null ? (
                          <p className="muted">
                            {Object.entries(metric.values)
                              .map(
                                ([name, value]) =>
                                  `${name}: ${value == null ? 'Not recorded' : scoreLabel(value)}`,
                              )
                              .join(' · ') || 'Not recorded'}
                          </p>
                        ) : null}
                        {delta == null &&
                        candidates.data &&
                        metric?.status === 'available' ? (
                          <p className="muted">
                            No comparable baseline recorded.
                          </p>
                        ) : null}
                        {measurement.coverage !== 'complete' ? (
                          <p className="filter-note">
                            Coverage: {measurement.coverage}
                          </p>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
                {measurements.data && final.missingMeasurements.length ? (
                  <p className="error-notice" role="status">
                    A returned measurement is no longer available in the
                    experiment records.
                  </p>
                ) : null}
                {!references.some(
                  (reference) => reference.kind === 'measurement',
                ) ? (
                  <p className="empty-state">
                    No final measurement reference was recorded. Other
                    measurements are available in Measurements.
                  </p>
                ) : null}
                {final.retestRef ? (
                  <a
                    className="text-link"
                    href={route(id, 'measurements', undefined, undefined, {
                      measurement: final.retestRef,
                    })}
                  >
                    View ranked candidate replay
                  </a>
                ) : null}
                {details.data.result.truncated ? (
                  <p className="filter-note">
                    The saved output exceeds the preview limit. Only top-level
                    references are available.
                  </p>
                ) : null}
              </CardContent>
            </Card>
          </>
        )
      ) : null}
      <Measurements id={id} />
    </div>
  );
}
