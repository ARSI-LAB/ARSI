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

import React, { useState } from 'react';
import type { EvolutionRecord } from '../../api/evolution-client';
import { route } from '../../app/routing';
const PolicyStructure = React.lazy(() =>
  import('./policy-structure').then((module) => ({
    default: module.PolicyStructure,
  })),
);

export function outcome(record: EvolutionRecord): string {
  if (record.snapshotMissing) return 'Snapshot unavailable';
  if (record.kind === 'initial') return 'Initial';
  if (record.restoredFrom && record.status === 'activated')
    return 'Rolled back';
  if (record.inProgress)
    return record.status === 'validated' || record.status === 'pending'
      ? 'Activation pending'
      : 'In progress';
  return record.status;
}

export function duration(record: EvolutionRecord): string | null {
  if (!record.finishedAt || !record.startedAt) return null;
  const ms = Date.parse(record.finishedAt) - Date.parse(record.startedAt);
  return !Number.isFinite(ms) || ms < 0
    ? null
    : ms < 1000
      ? ms + ' ms'
      : (ms / 1000).toFixed(1) + ' s';
}

function short(ref: string): string {
  return ref.length > 24 ? ref.slice(0, 20) + '…' : ref;
}

function Visits({
  id,
  record,
}: {
  id: string;
  record: EvolutionRecord;
}): React.JSX.Element {
  const visits = record.executions;
  return (
    <div className="section-stack">
      <h3>
        {record.strategyVersion
          ? 'Business calls with this Strategy revision'
          : 'Execution under this Policy'}
      </h3>
      {!visits.length ? (
        <p className="muted">No business attempts recorded for this version.</p>
      ) : null}
      {record.changedBindings.map((binding) => {
        const attempts = visits.filter(
          (visit) =>
            visit.bindingId === binding && visit.revisionRef === record.id,
        );
        const first =
          attempts.find((v) => v.used.length) ||
          attempts.find((v) => v.delivered) ||
          attempts[0];
        return (
          <p key={binding}>
            <strong>{binding}</strong> ·{' '}
            {!first ? (
              'No matching call recorded'
            ) : (
              <a
                className="text-link"
                href={route(id, 'calls', undefined, undefined, {
                  call: first.callId,
                  attempt: first.attemptId,
                })}
              >
                {first.used.length
                  ? 'Plugin reported use of ' + first.used.join(', ')
                  : first.delivered
                    ? 'Delivered · Use unconfirmed'
                    : 'Delivery unconfirmed'}
              </a>
            )}
          </p>
        );
      })}
      {visits.length ? (
        <div className="revision-visits">
          <table>
            <thead>
              <tr>
                <th>Step and attempt</th>
                <th>Binding</th>
                <th>Result</th>
                <th>Candidate and measurement</th>
              </tr>
            </thead>
            <tbody>
              {visits.map((v) => (
                <tr key={v.attemptId}>
                  <td>
                    <a
                      className="text-link"
                      title={v.attemptId}
                      href={route(id, 'calls', undefined, undefined, {
                        call: v.callId,
                        attempt: v.attemptId,
                      })}
                    >
                      {v.path ?? v.callId}
                    </a>
                  </td>
                  <td>
                    {v.bindingId}
                    {v.configDigest ? (
                      <small title={v.configDigest}>
                        Config {v.configDigest.slice(0, 10)}
                      </small>
                    ) : null}
                    {v.used.length ? (
                      <small>Used {v.used.join(', ')}</small>
                    ) : v.delivered ? (
                      <small>Delivered · Use unconfirmed</small>
                    ) : null}
                  </td>
                  <td>{v.status}</td>
                  <td>
                    {[...new Set([v.inputCandidate, v.outputCandidate])].map(
                      (candidate, index) =>
                        candidate ? (
                          <React.Fragment key={index}>
                            {index && v.inputCandidate ? ' → ' : null}
                            <a
                              className="text-link"
                              title={candidate}
                              href={route(id, 'candidates', candidate)}
                            >
                              {short(candidate)}
                            </a>
                          </React.Fragment>
                        ) : null,
                    )}
                    {v.measurement ? (
                      <small>
                        <a
                          className="text-link"
                          title={v.measurement}
                          href={route(
                            id,
                            'measurements',
                            undefined,
                            undefined,
                            { measurement: v.measurement },
                          )}
                        >
                          {short(v.measurement)}
                        </a>
                      </small>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

export function RevisionEvidence({
  id,
  record,
  records,
}: {
  id: string;
  record: EvolutionRecord;
  records: EvolutionRecord[];
}): React.JSX.Element {
  const [showTrace, setShowTrace] = useState(false);
  const [prior, setPrior] = useState(false);
  const parent = records.find((entry) => entry.id === record.parentRef);
  const selected = prior && parent ? parent : record;
  function link(ref: string): React.JSX.Element {
    const entry = records.find((r) => r.id === ref);
    return (
      <a
        className="text-link"
        title={ref}
        href={route(
          id,
          record.strategyVersion ? 'policy' : 'evolution',
          undefined,
          undefined,
          { revision: ref },
        )}
      >
        {entry ? 'V' + (entry.depth + 1) : short(ref)}
      </a>
    );
  }
  return (
    <div className="revision-evidence section-stack">
      {record.configChanges.map((change) => (
        <div key={change.binding + change.pointer} className="revision-scope">
          <strong>{change.binding}</strong>
          <code>{change.pointer}</code>
          <code>
            {change.before} → {change.after}
          </code>
        </div>
      ))}
      {record.hasStrategy &&
      record.kind === 'generated' &&
      !record.strategyChanges.some(
        (change) =>
          change.path.startsWith('steps/') ||
          change.path === 'output' ||
          change.path === 'policy.ts',
      ) ? (
        <p className="muted">Policy flow unchanged</p>
      ) : null}
      {record.authority ? (
        <div>
          <strong>
            {record.authority === 'recipe'
              ? 'Recipe permissions'
              : 'Default permissions'}
          </strong>
          <p>{record.grants.join(' · ') || 'No editable targets'}</p>
        </div>
      ) : null}
      {record.evidenceViewRef ? (
        <p>
          <strong>Evidence</strong> · {record.evidenceView} ·{' '}
          <code>{record.evidenceViewRef}</code>
        </p>
      ) : null}
      {record.parentRef ? (
        <p>
          {record.kind === 'attempt' &&
          !record.inProgress &&
          !record.strategyVersion
            ? 'Continuing with '
            : 'Parent '}
          {link(record.parentRef)}
          {record.restoredFrom ? (
            <> · Restore from {link(record.restoredFrom)}</>
          ) : null}
          {record.kind === 'generated' ? (
            <>
              {' '}
              → {record.status === 'activated' ? 'Activated' : 'Preview'} V
              {record.depth + 1}
            </>
          ) : null}
        </p>
      ) : null}
      {record.snapshotMissing ? (
        <p role="status">
          The historical snapshot is missing. Use cannot be confirmed.
        </p>
      ) : null}
      {record.strategyVersion ? (
        <p>
          <a
            className="text-link"
            title={record.strategyVersion}
            href={route(id, 'policy', undefined, undefined, {
              revision: record.strategyVersion,
            })}
          >
            Strategy trace · {short(record.strategyVersion)}
          </a>
        </p>
      ) : null}
      {record.strategyChanges.length ? (
        <div>
          <h3>Strategy changes</h3>
          <ul>
            {record.strategyChanges.map((change) => (
              <li key={change.path}>
                <code>{change.path}</code> · {change.action}
                {change.before || change.after ? (
                  <span>
                    {' '}
                    · {change.before ?? '—'} → {change.after ?? '—'}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {record.continuation.length ? (
        <div>
          <h3>Execution boundary</h3>
          {record.continuation.map((scope) => (
            <div className="revision-scope" key={scope.path}>
              <strong>{scope.path}</strong>
              {scope.preserved.length ? (
                <span>Completed · {scope.preserved.join(', ')}</span>
              ) : null}
              {scope.skipped.length ? (
                <span>Skipped on this visit · {scope.skipped.join(', ')}</span>
              ) : null}
              <span>
                {scope.active ? 'Inside ' + scope.active + ' · ' : ''}
                {scope.nextStep ? 'Next · ' + scope.nextStep : 'End of block'}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {record.strategyVersion && record.status === 'activated' ? (
        <Visits id={id} record={record} />
      ) : null}
      {record.hasStrategy ? (
        <>
          <div className="actions">
            <button
              className="quiet-button"
              aria-expanded={showTrace}
              onClick={() => setShowTrace(!showTrace)}
            >
              {showTrace ? 'Hide Strategy trace' : 'Show Strategy trace'}
            </button>
            {parent?.hasStrategy && showTrace ? (
              <div role="group" className="actions" aria-label="Policy version">
                {[parent, record].map((version) => (
                  <button
                    key={version.id}
                    className="quiet-button"
                    aria-pressed={version === selected}
                    onClick={() => setPrior(version === parent)}
                  >
                    V{version.depth + 1}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          {showTrace ? (
            <React.Suspense
              fallback={<p role="status">Loading Strategy trace…</p>}
            >
              <PolicyStructure id={id} revision={selected.id} />
            </React.Suspense>
          ) : null}
          <Visits id={id} record={showTrace ? selected : record} />
        </>
      ) : null}
    </div>
  );
}
