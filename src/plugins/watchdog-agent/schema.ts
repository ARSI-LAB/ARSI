import type { JsonObject } from '../../contracts/index.js';
import { object, string, strings } from '../../shared/json.js';

export function parseDecision(reply: string): JsonObject {
  const decision = object(
    JSON.parse(decisionPayload(reply)),
    'Watchdog decision',
  );
  if (
    decision.decision !== 'continue' &&
    decision.decision !== 'retry' &&
    decision.decision !== 'request-repair' &&
    decision.decision !== 'blocked'
  )
    throw new Error('Invalid Watchdog decision');
  const evidence = strings(decision.evidence, 'evidence');
  if (
    (decision.decision === 'retry' || decision.decision === 'request-repair') &&
    !evidence.length
  )
    throw new Error('Watchdog retry requires replay evidence');
  const report: JsonObject = {
    decision: decision.decision,
    ...(decision.decision === 'request-repair'
      ? { callId: string(decision.callId, 'failed plugin callId') }
      : {}),
    reason: string(decision.reason),
    actions: strings(decision.actions, 'actions'),
    evidence,
  };
  return report;
}

/** Some Agent backends wrap their final JSON in Markdown after a progress note. */
function decisionPayload(reply: string): string {
  const text = reply.trim();
  if (!text.endsWith('```')) return text;
  const lines = text.split(/\r?\n/);
  if (lines.pop()?.trim() !== '```') return text;
  const opening = lines.findIndex((line) => /^\s*```(?:json)?\s*$/i.test(line));
  // A preceding structured value or another block makes the decision ambiguous.
  if (opening < 0 || /[{}[\]]|```/.test(lines.slice(0, opening).join('\n')))
    return text;
  return lines.slice(opening + 1).join('\n');
}
