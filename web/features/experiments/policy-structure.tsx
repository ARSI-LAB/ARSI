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
import {
  parsePolicyStructure,
  type PolicyStructure as Structure,
} from '../../api/observation-client';
import { route } from '../../app/routing';
import { Feedback } from '../../components/observation-feedback';
import { useObservation } from './use-observation';

function Ref({ value }: { value: string | null }): React.JSX.Element {
  return value ? (
    <code title={value}>
      {value.length > 27 ? value.slice(0, 23) + '…' : value}
    </code>
  ) : (
    <>—</>
  );
}

export function PolicyStructure({
  id,
  revision,
}: {
  id: string;
  revision?: string;
}): React.JSX.Element {
  const result = useObservation(
    '/' +
      encodeURIComponent(id) +
      '/policy-structure' +
      (revision ? '?' + new URLSearchParams({ revision }) : ''),
    parsePolicyStructure,
  );
  return (
    <section className="policy-structure" aria-label="Strategy execution">
      <Feedback {...result} />
      {result.data ? (
        <StrategyTrace key={id + revision} model={result.data} />
      ) : null}
    </section>
  );
}

export function StrategyTrace({
  model,
}: {
  model: Structure;
}): React.JSX.Element {
  const [selected, setSelected] = useState('');
  const { completed, progress, attempts, reviews, decision } = model;
  const sessions = new Map(attempts.map((row) => [row.session, row.name]));
  const ordinals = new Map<string, number>();
  for (const row of model.calls)
    if (row.session && row.session !== 'default' && !ordinals.has(row.session))
      ordinals.set(row.session, ordinals.size + 1);
  for (const id of sessions.keys())
    if (!ordinals.has(id)) ordinals.set(id, ordinals.size + 1);
  const sessionName = (id: string | null) =>
    id === null
      ? 'Unrecorded'
      : id === 'default'
        ? 'Default'
        : 'Session ' +
          ordinals.get(id) +
          (sessions.has(id) ? ' · ' + sessions.get(id) : '');
  const calls = selected
    ? model.calls.filter((row) => row.attempt === selected)
    : model.calls;
  return (
    <>
      <header className="strategy-head">
        <div>
          <h2>Strategy execution</h2>
          <p className="muted">Recorded Sessions, attempts and calls</p>
        </div>
        {completed !== null ? (
          <strong>{completed} completed Sessions</strong>
        ) : null}
      </header>
      {model.notice ? <p className="muted">{model.notice}</p> : null}
      <dl className="strategy-facts">
        <div>
          <dt>Active version</dt>
          <dd>
            <Ref value={model.active} />
          </dd>
        </div>
        <div>
          <dt>Pending version</dt>
          <dd>
            <Ref value={model.pending} />
          </dd>
        </div>
        {model.selected ? (
          <div>
            <dt>Showing version</dt>
            <dd>
              <Ref value={model.selected} />
            </dd>
          </div>
        ) : null}
        {progress ? (
          <div title={progress.revision ?? undefined}>
            <dt>{progress.name}</dt>
            <dd>
              {progress.current}
              {progress.total === null ? null : ' / ' + progress.total}
            </dd>
          </div>
        ) : null}
        {decision ? (
          <div>
            <dt>Activation</dt>
            <dd>
              {decision.status}
              {decision.reason ? ' · ' + decision.reason : null}
            </dd>
          </div>
        ) : null}
      </dl>
      {reviews.length ? (
        <section>
          <h3>Reflection</h3>
          {reviews.map((review) => (
            <details key={review.id} className="strategy-review">
              <summary>
                {review.status} · <Ref value={review.parent} /> →{' '}
                <Ref value={review.revision} />
              </summary>
              {review.reason ? <p>{review.reason}</p> : null}
              {review.changes.length ? (
                <ul>
                  {review.changes.map((file) => (
                    <li key={file}>
                      <code>{file}</code>
                    </li>
                  ))}
                </ul>
              ) : null}
            </details>
          ))}
        </section>
      ) : null}
      <div className="strategy-head">
        <h3>Calls ({calls.length})</h3>
        {attempts.length ? (
          <label>
            Session attempt{' '}
            <select
              value={selected}
              onChange={(event) => setSelected(event.target.value)}
            >
              <option value="">All attempts</option>
              {attempts.map((attempt) => (
                <option key={attempt.id} value={attempt.id}>
                  {sessionName(attempt.session)} · {attempt.id.slice(0, 16)} ·{' '}
                  {attempt.status}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      {calls.length ? (
        <div className="strategy-scroll">
          <table>
            <thead>
              <tr>
                <th>Session</th>
                <th>Attempt</th>
                <th>Step</th>
                <th>Call</th>
                <th>Version</th>
                <th>Outcome</th>
              </tr>
            </thead>
            <tbody>
              {calls.map((call) => (
                <tr key={call.id}>
                  <td title={call.session ?? undefined}>
                    {sessionName(call.session)}
                  </td>
                  <td>
                    <Ref value={call.attempt} />
                  </td>
                  <td>{call.steps.join(' / ') || '—'}</td>
                  <td>
                    <a
                      href={route(
                        model.experimentId,
                        'calls',
                        undefined,
                        undefined,
                        { call: call.id },
                      )}
                      title={call.id}
                    >
                      {call.binding}
                    </a>
                  </td>
                  <td>
                    <Ref value={call.revision} />
                  </td>
                  <td>
                    {call.status}
                    {call.error ? <p>{call.error}</p> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : selected ? (
        <p className="muted">No calls recorded for this attempt.</p>
      ) : null}
    </>
  );
}
