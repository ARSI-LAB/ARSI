import React from 'react';
import type {
  MeasurementSummary,
  MetricRecord,
  MetricObservation,
} from '../../api/observation-client';
import { Status } from '../../components/observation-feedback';
import { MeasurementMetrics } from './measurement-metrics';

function sameMetric(a: MetricObservation, b: MetricObservation): boolean {
  return (
    a.name === b.name &&
    a.unit === b.unit &&
    a.definitionRef === b.definitionRef &&
    a.description === b.description &&
    a.status === b.status &&
    a.reason === b.reason &&
    Object.keys(a.values).length === Object.keys(b.values).length &&
    Object.entries(a.values).every(([key, value]) => b.values[key] === value)
  );
}

/** Item status and coverage come from the item, never its aggregate measurement. */
export function ItemResults({
  measurementRef,
  records,
  aggregate,
}: {
  aggregate?: MeasurementSummary;
  measurementRef: string;
  records: readonly MetricRecord[];
}): React.JSX.Element {
  const items = records.filter(
    (record) => record.ref === measurementRef && record.item !== null,
  );
  if (!items.length)
    return (
      <p className="empty-state">
        No item results recorded. Aggregate metrics are shown above.
      </p>
    );
  // The one-point inference adapter promotes this workload's metrics to run scope.
  // Other items, even those with equal scores, remain independent observations.
  const single = items.length === 1 ? items[0] : undefined;
  const promoted =
    aggregate &&
    aggregate.ref === measurementRef &&
    aggregate.status === 'succeeded' &&
    single?.item?.subjectKind === 'workload-point' &&
    single.status === 'succeeded' &&
    aggregate.comparisonKey &&
    aggregate.comparisonKey === single.comparisonKey;
  return (
    <div className="measurement-items">
      {items.map(({ item, status, coverage, metrics, comparisonKey }) => {
        if (!item) return null;
        const remaining = promoted
          ? metrics.filter(
              (metric) =>
                !aggregate.metrics.some((parent) => sameMetric(parent, metric)),
            )
          : metrics;
        return (
          <section className="measurement-item" key={item.id}>
            <header>
              <div>
                <p>{item.subjectKind}</p>
                <h4>{item.subjectId}</h4>
              </div>
              <Status value={status} />
            </header>
            <dl className="measurement-context">
              <div>
                <dt>Coverage</dt>
                <dd>{coverage}</dd>
              </div>
            </dl>
            {status !== 'succeeded' ? (
              <p className="muted">No valid score recorded.</p>
            ) : remaining.length || !metrics.length ? (
              <MeasurementMetrics metrics={remaining} />
            ) : (
              <p className="muted">
                This workload supplies the run metrics above.
              </p>
            )}
            <details className="measurement-identifiers">
              <summary>Item identifiers</summary>
              <dl className="facts">
                {item.id !== item.subjectId && (
                  <>
                    <dt>Item ID</dt>
                    <dd>{item.id}</dd>
                  </>
                )}
                <dt>Comparison key</dt>
                <dd>{comparisonKey ?? 'Not recorded'}</dd>
                {item.parametersRef && (
                  <>
                    <dt>Parameters reference</dt>
                    <dd>{item.parametersRef}</dd>
                  </>
                )}
              </dl>
            </details>
          </section>
        );
      })}
    </div>
  );
}
