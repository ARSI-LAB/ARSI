import type {
  MemoryChange,
  MemoryWrite,
} from '../../contracts/models/experience.js';
import {
  fields,
  nonempty,
  readFinding,
  readFindingPatch,
  readTopic,
  readTopicPatch,
  stringList,
} from '../../shared/experience.js';
import { json } from '../../shared/json.js';

function parseChange(value: unknown, organizer: boolean): MemoryChange {
  const item = fields(value);
  const { op } = item;
  if (!organizer && (op === 'move_observation' || op === 'merge_experience'))
    throw new Error('Only Organizer may split or merge topics.');
  const observationId = (): string =>
    nonempty(item.observationId, 'observationId');
  const fromId = (): string => nonempty(item.fromId, 'fromId');
  switch (op) {
    case 'update_topic':
      fields(item, ['op', 'set']);
      return { op, set: readTopicPatch(item.set) };
    case 'add_observation':
      fields(item, ['op', 'observation']);
      return { op, observation: readFinding(item.observation) };
    case 'update_observation': {
      fields(item, [
        'op',
        'observationId',
        'set',
        'addEvidence',
        'removeEvidence',
      ]);
      const set = item.set === undefined ? {} : readFindingPatch(item.set);
      const addEvidence =
        item.addEvidence === undefined
          ? []
          : stringList(item.addEvidence, 'addEvidence');
      const removeEvidence =
        item.removeEvidence === undefined
          ? []
          : stringList(item.removeEvidence, 'removeEvidence');
      if (
        !Object.keys(set).length &&
        !addEvidence.length &&
        !removeEvidence.length
      )
        throw new Error('Specify fields or evidence to change.');
      if (addEvidence.some((ref) => removeEvidence.includes(ref)))
        throw new Error('Cannot add and remove the same evidence.');
      return {
        op,
        observationId: observationId(),
        set,
        addEvidence,
        removeEvidence,
      };
    }
    case 'remove_observation':
      fields(item, ['op', 'observationId']);
      return { op, observationId: observationId() };
    case 'move_observation':
      fields(item, ['op', 'fromId', 'observationId']);
      return { op, fromId: fromId(), observationId: observationId() };
    case 'merge_experience':
      fields(item, ['op', 'fromId']);
      return { op, fromId: fromId() };
    case 'upsert_relation':
      fields(item, ['op', 'to', 'reason']);
      return {
        op,
        to: nonempty(item.to, 'to'),
        reason: nonempty(item.reason, 'reason').trim(),
      };
    case 'remove_relation':
      fields(item, ['op', 'to']);
      return { op, to: nonempty(item.to, 'to') };
    default:
      throw new Error('Unknown Memory change.');
  }
}

export function parseMemoryWrite(
  raw: unknown,
  organizer: boolean,
): MemoryWrite {
  json(raw);
  const item = fields(raw);
  if (!Array.isArray(item.changes) || !item.changes.length)
    throw new Error('changes must contain at least one operation.');
  const changes = item.changes.map((change) => parseChange(change, organizer));
  if (item.id !== undefined) {
    fields(item, ['id', 'changes']);
    return { id: nonempty(item.id, 'Topic ID'), changes };
  }
  fields(item, ['topic', 'keywords', 'changes']);
  if (
    !changes.some(
      (change) =>
        change.op === 'add_observation' || change.op === 'move_observation',
    ) ||
    changes.some((change) => change.op === 'merge_experience')
  )
    throw new Error(
      'Add or move a finding into a new topic. Merges require an existing target.',
    );
  return {
    ...readTopic({ topic: item.topic, keywords: item.keywords }),
    changes,
  };
}
