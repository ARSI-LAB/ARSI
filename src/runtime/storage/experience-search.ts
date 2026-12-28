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
  MemoryHit,
  Observation,
  Experience,
} from '../../contracts/models/experience.js';
import { memoryPageSize as pageSize } from '../../shared/experience.js';
import type { LibraryState } from './experience-library.js';

export { pageSize };
export function findingText(item: Observation): string {
  const conditions = Object.entries(item.conditions ?? {}).map(
    ([key, value]) =>
      key + '=' + (typeof value === 'string' ? value : JSON.stringify(value)),
  );
  return [item.finding, ...conditions, item.advice].filter(Boolean).join(' · ');
}
export function summaryOf(item: Experience): string {
  return (item.summary ?? item.observations[0]?.finding ?? '')
    .replace(/\s+/g, ' ')
    .slice(0, 240);
}
// Keep Han adjacent to numbers and normalize units such as "32 GB". Latin
// fragments must start and end at a word boundary ("100" cannot match "A100").
function searchable(text: string): string {
  return text
    .toLowerCase()
    .replace(
      /(?<=\p{Script=Han})\s+(?=[a-z0-9])|(?<=[a-z0-9])\s+(?=\p{Script=Han})/gu,
      '',
    )
    .replace(/(?<![a-z0-9])(\d+)\s+(?=[a-z])/g, '$1');
}
function matches(text: string, term: string): boolean {
  for (let i = text.indexOf(term); i >= 0; i = text.indexOf(term, i + 1)) {
    const before = text[i - 1] ?? '',
      after = text[i + term.length] ?? '';
    if (/^[a-z0-9]/.test(term) && /[a-z]/.test(before)) continue;
    if (/^\d/.test(term) && /\d/.test(before)) continue;
    if (/[a-z]$/.test(term) && /[a-z0-9]/.test(after)) continue;
    if (/\d$/.test(term) && /\d/.test(after)) continue;
    return true;
  }
  return false;
}

export function searchExperiences(
  state: LibraryState,
  query: string | undefined,
  offset: number,
  selected?: string,
): {
  matches: number;
  items: (MemoryHit & { count: number })[];
  matchedIds: string[];
} {
  const terms = [
    ...new Set(
      (query ?? '')
        .toLowerCase()
        .split(/\s+/u)
        .filter((t) => /[\p{L}\p{N}]/u.test(t)),
    ),
  ];
  const ranked = state.topics
    .flatMap((item) => {
      if (!terms.length)
        return query === undefined
          ? [{ item, rank: 0, summary: summaryOf(item), matchedIds: [] }]
          : [];
      const fields = [
        item.topic,
        item.category,
        item.summary,
        item.id,
        ...(item.keywords ?? []),
      ].map((x) => searchable(x ?? ''));
      const missing = terms.filter(
        (t) => !fields.some((field) => matches(field, t)),
      );
      // Never combine evidence from two unrelated observations to make one hit.
      const hits = item.observations
        .flatMap((obs) => {
          const text = findingText(obs);
          const body = searchable(text);
          const count = terms.filter((t) => matches(body, t)).length;
          if (!count || !missing.every((t) => matches(body, t))) return [];
          return [{ id: obs.id, count, text }];
        })
        .sort((a, b) => b.count - a.count);
      if (!hits.length && missing.length) return [];
      const best = hits[0];
      const rank = best?.count === terms.length ? 3 : best ? 2 : 1;
      const aliases = terms.filter((t) =>
        fields.slice(4).some((field) => matches(field, t)),
      );
      const alias = aliases.length ? 'Alias ' + aliases.join(', ') + ' · ' : '';
      const summary = best
        ? (alias + 'Finding ' + best.text).slice(0, 340)
        : summaryOf(item);
      return [{ item, rank, summary, matchedIds: hits.map((h) => h.id) }];
    })
    .sort(
      (a, b) => b.rank - a.rank || a.item.topic.localeCompare(b.item.topic),
    );
  const items = ranked
    .slice(offset, offset + pageSize)
    .map(({ item, summary }) => ({
      id: item.id,
      topic: item.topic,
      summary,
      count: item.observations.length,
      ...(item.category ? { category: item.category } : {}),
    }));
  return {
    items,
    matches: ranked.length,
    matchedIds:
      ranked.find((r) => r.item.id === (selected ?? items[0]?.id))
        ?.matchedIds ?? [],
  };
}
