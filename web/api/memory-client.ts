import type {
  ExperienceDetail,
  MemoryEdit,
  MemoryPage,
} from '../../src/contracts/models/experience.js';
import {
  fields,
  nonempty,
  readFindings,
  readTopic,
  stringList,
  libraryName,
} from '../../src/shared/experience.js';
import { readProjection } from './observation-client.js';

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error('Invalid Memory count.');
  return value;
}

function parseDetail(raw: unknown): ExperienceDetail {
  const item = fields(raw);
  if (!Array.isArray(item.relations) || !Array.isArray(item.incoming))
    throw new Error('Invalid Memory links.');
  return {
    id: nonempty(item.id, 'ID'),
    ...readTopic({ topic: item.topic, keywords: item.keywords }),
    observations: readFindings(item.observations),
    materialNames: Object.fromEntries(
      Object.entries(fields(item.materialNames)).map(([ref, name]) => [
        ref,
        nonempty(name, 'Material name'),
      ]),
    ),
    incoming: item.incoming.map((value) => {
      const link = fields(value);
      return {
        sourceId: nonempty(link.sourceId, 'Source'),
        topic: nonempty(link.topic, 'Source topic'),
        reason: nonempty(link.reason, 'Reason'),
      };
    }),
    relations: item.relations.map((value) => {
      const link = fields(value);
      return {
        to: nonempty(link.to, 'Target'),
        topic: nonempty(link.topic, 'Linked topic'),
        reason: nonempty(link.reason, 'Reason'),
      };
    }),
  };
}

export function readMemory(
  path: string,
  signal: AbortSignal,
): Promise<MemoryPage> {
  return readProjection(
    path,
    (raw) => {
      const data = fields(raw);
      if (!Array.isArray(data.items) || typeof data.writable !== 'boolean')
        throw new Error('Invalid Memory response.');
      return {
        library: libraryName(data.library),
        libraries: stringList(data.libraries, 'Libraries'),
        matchedIds: stringList(data.matchedIds, 'Matched findings'),
        writable: data.writable,
        total: count(data.total),
        findings: count(data.findings),
        matches: count(data.matches),
        nextOffset: data.nextOffset === null ? null : count(data.nextOffset),
        items: data.items.map((value) => {
          const item = fields(value);
          return {
            id: nonempty(item.id, 'ID'),
            topic: nonempty(item.topic, 'Topic'),
            summary: nonempty(item.summary, 'Summary'),
            count: count(item.count),
          };
        }),
        detail: data.detail === null ? null : parseDetail(data.detail),
      };
    },
    signal,
  );
}

export function readMaterial(
  library: string,
  ref: string,
  signal: AbortSignal,
): Promise<{ name: string; view: string; text: string }> {
  return readProjection(
    'api/memory/materials/' +
      encodeURIComponent(ref) +
      '?' +
      new URLSearchParams({ library }),
    (raw) => {
      const data = fields(raw);
      if (typeof data.text !== 'string')
        throw new Error('Invalid material content.');
      return {
        name: nonempty(data.name, 'Material name'),
        view: nonempty(data.view, 'Material view'),
        text: data.text,
      };
    },
    signal,
  );
}

export class ReviewRequired extends Error {
  constructor(
    message: string,
    readonly existingId?: string,
  ) {
    super(message);
  }
}

/** Retry only the user's patch against the exact version displayed for review. */
export function reviewedEdit(
  edit: MemoryEdit,
  latest: ExperienceDetail,
): MemoryEdit {
  if (edit.op === 'create' || edit.id !== latest.id)
    throw new Error('Check the selected topic before saving.');
  if (edit.op === 'topic') {
    const { topic, keywords } = latest;
    return { ...edit, before: { topic, keywords } };
  }
  if (edit.op === 'link') {
    const link = latest.relations.find(({ to }) => to === edit.to);
    if ((edit.before === undefined) !== (link === undefined))
      throw new Error('The link was added or removed. Check the latest links.');
    // Retargeting a link alone must preserve a concurrent edit to the reason.
    const after = edit.after === edit.before ? link?.reason : edit.after;
    return { ...edit, before: link?.reason, after };
  }
  if (!edit.before) {
    if (
      latest.observations.some((item) => item.finding === edit.after?.finding)
    )
      throw new Error(
        'A finding with this text already exists. Check it before adding another.',
      );
    return edit;
  }
  const item = latest.observations.find(({ id }) => id === edit.before?.id);
  if (!item)
    throw new Error('This finding was removed or moved to another topic.');
  const { updatedAt: _time, ...before } = item;
  if (!edit.after) return { ...edit, before };
  const after = { ...edit.after };
  // The form submits all conditions. Carry forward only the keys the user changed.
  if (after.conditions !== undefined) {
    const original = edit.before.conditions;
    const draft = after.conditions ?? {};
    const merged = new Map(Object.entries(before.conditions ?? {}));
    for (const key of Object.keys(original ?? {}))
      if (!Object.hasOwn(draft, key)) merged.delete(key);
    for (const [key, value] of Object.entries(draft))
      if (JSON.stringify(original?.[key]) !== JSON.stringify(value))
        merged.set(key, value);
    after.conditions = merged.size ? Object.fromEntries(merged) : null;
  }
  if (after.evidence) {
    // Only detach refs explicitly unchecked in the original draft.
    const kept = new Set(after.evidence);
    const removed = new Set(
      edit.before.evidence?.filter((ref) => !kept.has(ref)),
    );
    after.evidence = before.evidence?.filter((ref) => !removed.has(ref)) ?? [];
  }
  return { ...edit, before, after };
}

/** An interrupted POST may have committed. Only a new read can resolve that outcome. */
export async function saveMemory(edit: MemoryEdit): Promise<string> {
  let response: Response;
  let result: Record<string, unknown>;
  try {
    response = await fetch('api/memory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(edit),
      signal: AbortSignal.timeout(15000),
    });
    result = fields(await response.json());
  } catch {
    throw new ReviewRequired(
      'Save result unknown. Check the latest content before trying again.',
    );
  }
  if (!response.ok) {
    const message =
      typeof result.error === 'string'
        ? result.error
        : 'Could not save changes.';
    if (response.status === 409 || response.status >= 500)
      throw new ReviewRequired(
        message,
        typeof result.existingId === 'string' ? result.existingId : undefined,
      );
    throw new Error(message);
  }
  if (
    typeof result.id !== 'string' ||
    !result.id ||
    ('id' in edit && edit.id !== result.id)
  )
    throw new ReviewRequired(
      'Save result unknown. Refresh to verify your changes.',
    );
  return result.id;
}
