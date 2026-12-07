import React from 'react';
import type { WatchdogIncident } from '../../../src/contracts/observation';
import { Timestamp } from '../../components/observation-feedback';

export function WatchdogHistory({
  incidents,
}: {
  incidents?: WatchdogIncident[];
}): React.JSX.Element | null {
  if (!incidents?.length) return null;
  return (
    <section className="panel" aria-label="Watchdog history">
      <h2>Watchdog history</h2>
      {incidents
        .slice()
        .reverse()
        .map((item) => (
          <article key={item.id}>
            <h3>
              {item.trigger === 'process-exit'
                ? 'Unexpected process exit'
                : 'Experiment failed'}
            </h3>
            <p className="muted">
              <Timestamp value={item.at} /> · {item.mode}
            </p>
            <p>{item.detail}</p>
            {item.decision && (
              <p>
                <strong>Decision</strong> {item.decision} · {item.reason}
              </p>
            )}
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
                  {item.evidence.map((ref, i) => (
                    <li key={i}>
                      <code>{ref}</code>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {item.changedFields.length > 0 && (
              <>
                <h4>Changed settings</h4>
                <ul>
                  {item.changedFields.map((field) => (
                    <li key={field}>
                      <code>{field}</code>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <p>
              <strong>Execution outcome</strong> {item.outcome}
            </p>
            {item.replayProgress && (
              <p>
                <strong>Replay progress</strong> {item.replayProgress}
              </p>
            )}
            {item.error && <p className="error-notice">{item.error}</p>}
          </article>
        ))}
    </section>
  );
}
