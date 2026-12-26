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
import type {
  ExperimentOverview,
  WatchdogIncident,
} from '../../../src/contracts/observation';
import { route } from '../../app/routing';
import { Timestamp } from '../../components/observation-feedback';
import { Card, CardContent } from '../../components/ui/card';

const permissions: Record<string, string> = {
  basic: 'Continue, restart with the existing settings, or stop.',
  dangerous:
    'The Agent can change host files and services. External changes are not rolled back automatically.',
  repair:
    'Adjust this run’s private Recipe and environment within the experiment instructions before restarting, continue unchanged, or stop.',
};

const outcomes: Record<string, string> = {
  diagnosing: 'Diagnosing',
  continued: 'Continued in the same worker',
  resuming: 'Resuming',
  succeeded: 'Experiment completed',
  degraded: 'Completed with degraded results',
  failed: 'Retry failed',
  interrupted: 'Interrupted',
  blocked: 'Stopped',
  cancelled: 'Cancelled',
};

function Incident({
  item,
  latest,
}: {
  item: WatchdogIncident;
  latest: boolean;
}): React.JSX.Element {
  const decision =
    item.decision === 'retry'
      ? 'Restart from checkpoint'
      : item.decision === 'continue'
        ? 'Continue'
        : item.decision === 'blocked'
          ? 'Stop'
          : null;
  const outcome =
    item.outcome === 'blocked' && !decision
      ? 'Diagnosis failed'
      : (outcomes[item.outcome] ?? item.outcome);
  const executionError =
    item.error !== item.detail &&
    item.error !== `Watchdog blocked: ${item.reason}`
      ? item.error
      : null;
  return (
    <details className="inspector-inputs" open={latest}>
      <summary className="focus-visible:-outline-offset-2">
        <span className="section-heading flex-1">
          <span className="grid">
            <strong className="text-base text-foreground">
              {item.trigger === 'process-exit'
                ? 'Unexpected process exit'
                : item.trigger === 'evolution-rejected'
                  ? 'Evolution update rejected'
                  : item.trigger === 'call-unknown'
                    ? 'Call outcome unknown'
                    : item.trigger === 'call-failed'
                      ? 'Call failed'
                      : item.trigger === 'task-failed'
                        ? 'Evaluator task failed'
                        : 'Experiment failed'}
            </strong>
            <small className="muted font-medium">
              <Timestamp value={item.at} /> · {item.mode}
            </small>
          </span>
          <span
            className="status-badge wd-outcome"
            data-status={
              Object.hasOwn(outcomes, item.outcome) ? item.outcome : undefined
            }
          >
            {outcome}
          </span>
        </span>
      </summary>
      <CardContent className="border-t">
        <dl className="facts wd-facts">
          <dt>Trigger</dt>
          <dd>{item.detail}</dd>
          {decision && (
            <>
              <dt>Agent decision</dt>
              <dd>
                <strong>{decision}</strong>
                {item.reason && <p className="mt-1">{item.reason}</p>}
              </dd>
            </>
          )}
          {(item.changedFields.length > 0 || item.decision === 'retry') && (
            <>
              <dt>Changed settings</dt>
              <dd>
                {item.changedFields.length ? (
                  <ul className="p-0">
                    {item.changedFields.map((field) => (
                      <li key={field}>
                        <code className="rounded-sm bg-muted px-1">
                          {field}
                        </code>
                      </li>
                    ))}
                  </ul>
                ) : (
                  'No recorded changes'
                )}
              </dd>
            </>
          )}
          {item.replayProgress && (
            <>
              <dt>Replay progress</dt>
              <dd>{item.replayProgress}</dd>
            </>
          )}
          {executionError && (
            <>
              <dt>Execution error</dt>
              <dd className="error-text">{executionError}</dd>
            </>
          )}
        </dl>
        {(item.actions.length > 0 || item.evidence.length > 0) && (
          <details className="measurement-identifiers mt-4 border-t pt-2">
            <summary className="font-semibold">Investigation details</summary>
            {Object.entries({
              'Actions reported by Agent': item.actions,
              Evidence: item.evidence,
            }).map(
              ([title, entries]) =>
                entries.length > 0 && (
                  <div key={title} className="mt-3 max-w-[78ch]">
                    <h4 className="font-semibold">{title}</h4>
                    <ul className="list-disc space-y-2">
                      {entries.map((entry, i) => (
                        <li key={i}>{entry}</li>
                      ))}
                    </ul>
                  </div>
                ),
            )}
          </details>
        )}
      </CardContent>
    </details>
  );
}

export function Watchdog({
  data,
}: {
  data: ExperimentOverview;
}): React.JSX.Element {
  const config = data.watchdogConfig;
  const incidents = data.watchdog ?? [];
  return (
    <section
      className="section-stack max-w-[1060px] wrap-anywhere"
      aria-label="Watchdog"
    >
      <header className="section-heading">
        <h2 className="text-xl">Watchdog</h2>
        <a className="text-link" href={route(data.id, 'recipe')}>
          View Recipe
        </a>
      </header>
      <section className="wd-config" aria-label="Watchdog configuration">
        <div>
          <h3 className="muted">Recovery mode</h3>
          <strong className="text-xl capitalize">
            {config === false ? 'Disabled' : (config?.mode ?? 'Not recorded')}
          </strong>
        </div>
        {config && (
          <div className="max-w-[72ch] space-y-1">
            <p>{permissions[config.mode]}</p>
            {config.promptFile && (
              <p className="text-sm">
                Instructions <code>{config.promptFile}</code>
              </p>
            )}
            {config.agentRef && (
              <p className="text-sm">
                Agent binding <code>{config.agentRef}</code>
              </p>
            )}
          </div>
        )}
      </section>
      <div>
        <h3 className="mb-3 text-lg">
          Incident history <span className="muted">{incidents.length}</span>
        </h3>
        <Card className="overflow-clip">
          {incidents.length ? (
            incidents
              .slice()
              .reverse()
              .map((item, i) => (
                <Incident key={item.id} item={item} latest={i === 0} />
              ))
          ) : (
            <p className="empty-state">
              {config === false
                ? 'Watchdog was disabled for this experiment.'
                : 'No Watchdog incidents recorded for this experiment.'}
            </p>
          )}
        </Card>
      </div>
    </section>
  );
}
