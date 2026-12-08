import React from 'react';
import type {
  ExperimentOverview,
  WatchdogIncident,
} from '../../../src/contracts/observation';
import { route } from '../../app/routing';
import { Timestamp } from '../../components/observation-feedback';

const permissions: Record<string, string> = {
  basic: 'Continue, restart with the existing settings, or stop.',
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
    <details className="wd-incident" open={latest}>
      <summary className="wd-incident-heading">
        <span className="wd-chevron" aria-hidden="true">
          ›
        </span>
        <span className="wd-event">
          <strong>
            {item.trigger === 'process-exit'
              ? 'Unexpected process exit'
              : item.trigger === 'evolution-rejected'
                ? 'Evolution update rejected'
                : item.trigger === 'call-unknown'
                  ? 'Call outcome unknown'
                  : item.trigger === 'call-failed'
                    ? 'Call failed'
                    : 'Experiment failed'}
          </strong>
          <small>
            <Timestamp value={item.at} /> · {item.mode}
          </small>
        </span>
        <span className="wd-outcome" data-outcome={item.outcome}>
          {outcome}
        </span>
      </summary>
      <dl className="wd-facts">
        <dt>Trigger</dt>
        <dd>{item.detail}</dd>
        {decision && (
          <>
            <dt>Agent decision</dt>
            <dd>
              <strong>{decision}</strong>
              {item.reason && <p>{item.reason}</p>}
            </dd>
          </>
        )}
        {item.changedFields.length > 0 && (
          <>
            <dt>Changed settings</dt>
            <dd>
              <ul className="wd-fields">
                {item.changedFields.map((field) => (
                  <li key={field}>
                    <code>{field}</code>
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
        {item.decision === 'retry' && item.changedFields.length === 0 && (
          <>
            <dt>Changed settings</dt>
            <dd>No recorded changes</dd>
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
            <dd className="wd-error">{executionError}</dd>
          </>
        )}
      </dl>
      {(item.actions.length > 0 || item.evidence.length > 0) && (
        <details className="wd-investigation">
          <summary>Investigation details</summary>
          {item.actions.length > 0 && (
            <>
              <h4>Actions reported by Agent</h4>
              <ul>
                {item.actions.map((action, i) => (
                  <li key={i}>{action}</li>
                ))}
              </ul>
            </>
          )}
          {item.evidence.length > 0 && (
            <>
              <h4>Evidence</h4>
              <ul>
                {item.evidence.map((note, i) => (
                  <li key={i}>{note}</li>
                ))}
              </ul>
            </>
          )}
        </details>
      )}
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
    <section className="wd-page" aria-label="Watchdog">
      <header className="wd-heading">
        <h2>Watchdog</h2>
        <a className="text-link" href={route(data.id, 'recipe')}>
          View Recipe
        </a>
      </header>
      <section className="wd-config" aria-label="Watchdog configuration">
        <div>
          <h3>Recovery mode</h3>
          <strong className="wd-mode">
            {config === false ? 'Disabled' : (config?.mode ?? 'Not recorded')}
          </strong>
        </div>
        {config && (
          <div className="wd-config-body">
            <p>{permissions[config.mode]}</p>
            {config.promptFile && (
              <p>
                Instructions <code>{config.promptFile}</code>
              </p>
            )}
            {config.agentRef && (
              <p>
                Agent binding <code>{config.agentRef}</code>
              </p>
            )}
          </div>
        )}
      </section>
      <h3 className="wd-history-title">
        Incident history <span>{incidents.length}</span>
      </h3>
      {incidents.length ? (
        <div className="wd-history">
          {incidents
            .slice()
            .reverse()
            .map((item, i) => (
              <Incident key={item.id} item={item} latest={i === 0} />
            ))}
        </div>
      ) : (
        <p className="wd-empty">
          {config === false
            ? 'Watchdog was disabled for this experiment.'
            : 'No Watchdog incidents recorded for this experiment.'}
        </p>
      )}
    </section>
  );
}
