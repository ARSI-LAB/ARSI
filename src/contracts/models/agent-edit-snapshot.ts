import { object, string } from '../../shared/json.js';

export type EditSnapshotItem =
  | { artifactRef: string; reason: string; note?: string; noteError?: string }
  | { error: string };

export function parseEditSnapshotItems(value: unknown): EditSnapshotItem[] {
  if (!Array.isArray(value))
    throw new Error('Expected Agent edit snapshot items');
  return value.map((entry) => {
    const item = object(entry);
    if (typeof item.error === 'string') return { error: item.error };
    if (typeof item.reason !== 'string')
      throw new Error('Expected Agent edit rationale');
    if (item.note !== undefined && typeof item.note !== 'string')
      throw new Error('Expected Agent edit note');
    return {
      artifactRef: string(item.artifactRef),
      reason: item.reason,
      ...(item.note === undefined ? {} : { note: item.note }),
      ...(item.noteError === undefined
        ? {}
        : { noteError: string(item.noteError) }),
    };
  });
}
