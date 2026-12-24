import { isDeepStrictEqual } from 'node:util';
import { stringify } from 'yaml';
import { parseDshFields } from '../format.js';
import type { Change } from '../transaction.js';

export function dshSnapshot(text: string, ids: string[]) {
  const selected = parseDshFields(text).filter((entry) =>
    ids.includes(entry.id),
  );
  if (ids.length !== selected.length) throw new TypeError('Missing DSH field');
  return stringify(
    selected.map((entry) => entry.patch),
    { lineWidth: 0 },
  );
}

export function dshFields(text: string) {
  return parseDshFields(text).map(({ id, field, value }) => ({
    id,
    field,
    value,
  }));
}

export function dshUpdate(text: string, change: Change): string {
  const current = parseDshFields(text).find((field) => field.id === change.id);
  if (
    !current ||
    !isDeepStrictEqual(current.field, change.field) ||
    JSON.stringify(current.value) !== change.before ||
    change.after === null
  )
    throw new TypeError('DSH profile changed');
  const literal = change.restore ?? change.after;
  if (/[\r\n]/u.test(literal))
    throw new TypeError('Expected a single DSH literal');
  const result =
    text.slice(0, current.start) + literal + text.slice(current.end);
  const updated = parseDshFields(result).find(
    (field) => field.id === change.id,
  );
  if (
    !updated ||
    JSON.stringify(updated.value) !== change.after ||
    updated.start !== current.start ||
    updated.end !== updated.start + literal.length
  )
    throw new TypeError('Invalid DSH profile update');
  change.restore = text.slice(current.start, current.end);
  return result;
}
