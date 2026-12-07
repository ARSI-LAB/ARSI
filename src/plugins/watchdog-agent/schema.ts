import type { JsonObject } from '../../contracts/index.js';
import { object, string, strings } from '../../shared/json.js';

export function parseDecision(reply: string): JsonObject {
  const decision = object(JSON.parse(reply), 'Watchdog decision');
  if (decision.decision !== 'retry' && decision.decision !== 'blocked')
    throw new Error('Invalid Watchdog decision');
  const evidence = strings(decision.evidence, 'evidence');
  if (decision.decision === 'retry' && !evidence.length)
    throw new Error('Watchdog retry requires replay evidence');
  const report: JsonObject = {
    decision: decision.decision,
    reason: string(decision.reason),
    actions: strings(decision.actions, 'actions'),
    evidence,
  };
  return report;
}
