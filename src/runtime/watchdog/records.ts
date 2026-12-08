import type { FactStore, JsonObject } from '../../contracts/index.js';
import { optionalFact } from '../../shared/optional-fact.js';
import { object } from '../../shared/json.js';

/** Diagnosis needs every unfinished or unsuccessful receipt, including nested plugin calls. */
export async function interruptedCalls(
  facts: FactStore,
  id: string,
): Promise<string[]> {
  const calls = facts.scan ? facts.scan('calls') : await facts.list('calls');
  const interrupted: string[] = [];
  for await (const call of calls) {
    if (
      call.experimentId === id &&
      call.status !== 'succeeded' &&
      typeof call.callId === 'string'
    )
      interrupted.push(call.callId);
  }
  return interrupted;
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

/** The worker owns live incidents until exit; the guardian owns process recovery. */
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

export async function saveIncident(
  facts: FactStore,
  id: string,
  incident: JsonObject,
): Promise<void> {
  const incidents = await readWatchdog(facts, id);
  const previous = incidents.find((row) => row.id === incident.id);
  if (previous) Object.assign(previous, incident);
  else incidents.push(incident);
  await facts.write('watchdog', id, { experimentId: id, incidents });
}
