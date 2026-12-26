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

import React from 'react';
import type { MeasurementSummary } from '../../api/observation-client';
import {
  primaryMetric,
  metricLabel,
} from '../../../src/shared/observation/measurement-score.js';
import { scoreLabel } from '../../../src/shared/observation/record-identifiers.js';

export function measurementMetricValue(
  metric: MeasurementSummary['metrics'][number] | undefined,
): string {
  if (!metric) return '—';
  if (metric.status !== 'available') return metric.reason ?? metric.status;
  if ('value' in metric.values)
    return metric.values.value == null ? '—' : scoreLabel(metric.values.value);
  return (
    Object.entries(metric.values)
      .map(
        ([name, number]) =>
          `${name}: ${number == null ? '—' : scoreLabel(number)}`,
      )
      .join(' · ') || '—'
  );
}

export function MeasurementMetrics({
  metrics,
}: {
  metrics: MeasurementSummary['metrics'];
}): React.JSX.Element {
  const primary = primaryMetric(metrics);
  const passed = metrics.find(
    (metric) => metric.name === 'reward.tests_passed',
  );
  const total = metrics.find((metric) => metric.name === 'reward.tests_total');
  const displayed = [
    ...(primary && primary !== passed && primary !== total ? [primary] : []),
    ...metrics.filter(
      (metric) => metric !== primary && metric !== passed && metric !== total,
    ),
  ];
  const labelCounts = new Map<string, number>();
  for (const metric of displayed) {
    const label = metricLabel(metric);
    labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
  }
  if (!primary) return <p className="muted">No metrics recorded.</p>;
  return (
    <dl className="measurement-metrics">
      {displayed.map((metric) => (
        <div
          key={JSON.stringify([metric.name, metric.definitionRef, metric.unit])}
        >
          <dt>
            {metricLabel(metric)}
            {labelCounts.get(metricLabel(metric))! > 1 ? (
              <span className="muted"> · {metric.name}</span>
            ) : null}
          </dt>
          <dd>
            {metric.status === 'available' ? (
              measurementMetricValue(metric)
            ) : (
              <span className="metric-unavailable">
                Unavailable{metric.reason && <small>{metric.reason}</small>}
              </span>
            )}
          </dd>
        </div>
      ))}
      {passed || total ? (
        <div>
          <dt>Tests passed</dt>
          <dd>
            {measurementMetricValue(passed)}
            {total ? ` / ${measurementMetricValue(total)}` : ''}
          </dd>
        </div>
      ) : null}
    </dl>
  );
}
