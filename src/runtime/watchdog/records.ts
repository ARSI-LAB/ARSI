import type { FactStore, JsonObject } from '../../contracts/index.js';
import { optionalFact } from '../../shared/optional-fact.js';
import { object } from '../../shared/json.js';
import { readRetryCalls } from '../manager/retry.js';

export async function interruptedCalls(
  facts: FactStore,
  id: string,
): Promise<string[]> {
  const receipts = await readRetryCalls(facts, id);
  return [...receipts.values()].flatMap((call) =>
    call.status !== 'succeeded' && typeof call.callId === 'string'
      ? [call.callId]
      : [],
  );
}

export async function passedInterruptedCalls(
  facts: FactStore,
  ids: string[],
): Promise<boolean> {
  if (!ids.length) return false;
  for (const id of ids) {
    if ((await optionalFact(facts, 'calls', id))?.status !== 'succeeded')
      return false;
  }
  return true;
}

/** The guardian creates and closes incidents. Its worker persists the decision before replay. */
export async function readWatchdog(
  facts: Pick<FactStore, 'read'>,
  id: string,
): Promise<JsonObject[]> {
  const saved = await optionalFact(facts, 'watchdog', id);
  if (!saved) return [];
  if (!Array.isArray(saved.incidents))
    throw new Error('Invalid Watchdog history');
  return saved.incidents.map((item) => object(item, 'Watchdog incident'));
}

export async function recordWatchdogDecision(
  facts: FactStore,
  id: string,
  incidentId: string,
  report: JsonObject,
): Promise<void> {
  const incidents = await readWatchdog(facts, id);
  const incident = incidents.at(-1);
  if (incident?.id !== incidentId)
    throw new Error('Watchdog recovery incident changed');
  Object.assign(incident, report, {
    outcome: report.decision === 'retry' ? 'resuming' : 'blocked',
  });
  await facts.write('watchdog', id, { experimentId: id, incidents });
}
