// Copyright 2026 Huawei Technologies Co., Ltd.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import type {
  ExperienceDetail,
  MemoryEdit,
  MemoryPage,
} from '../../src/contracts/models/experience.js';
import {
  fields,
  nonempty,
  readFindings,
  readCandidateLink,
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
  return {
    id: nonempty(item.id, 'ID'),
    ...readTopic({
      topic: item.topic,
      keywords: item.keywords,
      category: item.category,
      summary: item.summary,
    }),
    observations: readFindings(item.observations),
    ...(Array.isArray(item.candidateLinks)
      ? { candidateLinks: item.candidateLinks.map(readCandidateLink) }
      : {}),
    materialNames: Object.fromEntries(
      Object.entries(fields(item.materialNames)).map(([ref, name]) => [
        ref,
        nonempty(name, 'Material name'),
      ]),
    ),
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
            ...(item.category
              ? { category: nonempty(item.category, 'Category') }
              : {}),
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

type FileIndex = {
  mode: 'changed' | 'full';
  omitted: number;
  items: { path: string; redacted: boolean }[];
};
function fileIndex(text: string): FileIndex {
  const row = fields(JSON.parse(text));
  if (
    (row.mode !== 'full' && row.mode !== 'changed') ||
    !Array.isArray(row.files)
  )
    throw new Error('Invalid candidate file index');
  return {
    mode: row.mode,
    omitted: count(row.omitted),
    items: row.files.map((raw: unknown) => {
      const value = fields(raw);
      return {
        path: nonempty(value.path, 'Candidate file'),
        redacted: value.redacted === true,
      };
    }),
  };
}

export function readMaterial(
  library: string,
  ref: string,
  signal: AbortSignal,
  candidate?: { candidateId: string; path?: string },
): Promise<{ name: string; view: string; text: string; files?: FileIndex }> {
  return readProjection(
    'api/memory/materials/' +
      encodeURIComponent(ref) +
      '?' +
      new URLSearchParams({ library, ...candidate }),
    (raw) => {
      const data = fields(raw);
      if (typeof data.text !== 'string')
        throw new Error('Invalid material content.');
      return {
        name: nonempty(data.name, 'Material name'),
        view: nonempty(data.view, 'Material view'),
        text: data.text,
        ...(candidate && !candidate.path
          ? { files: fileIndex(data.text) }
          : {}),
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
    const { topic, keywords, category, summary } = latest;
    return {
      ...edit,
      before: readTopic({ topic, keywords, category, summary }),
    };
  }
  // The library deduplicates complete findings, including their conditions.
  if (!edit.before) return edit;
  const item = latest.observations.find(({ id }) => id === edit.before?.id);
  if (!item)
    throw new Error('This finding was removed or moved to another topic.');
  const { updatedAt: _time, ...before } = item;
  return { ...edit, before };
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
