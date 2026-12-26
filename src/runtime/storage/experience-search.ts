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

import type { DatabaseSync } from 'node:sqlite';
import type {
  Experience,
  MemoryHit,
  Observation,
} from '../../contracts/models/experience.js';
import {
  memoryPageSize as pageSize,
  nonempty,
  readFindings,
} from '../../shared/experience.js';
import { canonical } from '../../shared/json.js';

export const searchSchema = `
  CREATE VIRTUAL TABLE topic_fts USING fts5(
    owner UNINDEXED, topic, keywords, exactTopic UNINDEXED, exactKeywords UNINDEXED);
  CREATE VIRTUAL TABLE finding_fts USING fts5(
    owner UNINDEXED, finding, conditions, advice, exactFinding UNINDEXED,
    exactConditions UNINDEXED, exactAdvice UNINDEXED, observationId UNINDEXED);
`;
const han = /\p{Script=Han}/u;
function tokenize(text: string): string {
  return text
    .replace(/\p{Script=Han}/gu, ' $& ')
    .replace(/(?<![\p{L}\p{N}])(\d+)(?=[a-z])/giu, '$1 ');
}
function exact(text: string): string {
  return text
    .replace(
      /(?<=\p{Script=Han})\s+(?=[A-Za-z0-9])|(?<=[A-Za-z0-9])\s+(?=\p{Script=Han})/gu,
      '',
    )
    .replace(/(?<![A-Za-z0-9])(\d+)\s+(?=[a-z])/gi, '$1');
}
function conditions(item: Observation): string {
  return Object.entries(item.conditions ?? {})
    .map(
      ([name, value]) =>
        name + '=' + (typeof value === 'string' ? value : canonical(value)),
    )
    .join('\n');
}
function projection(values: string[]): string[] {
  return [...values.map(tokenize), ...values.map(exact)];
}

/** FTS is local and derived. Updating a relation or timestamp never reindexes text. */
export function indexExperience(
  db: DatabaseSync,
  before?: Experience,
  after?: Experience,
): void {
  const id = (after ?? before)!.id;
  if (
    before?.topic !== after?.topic ||
    canonical(before?.keywords ?? []) !== canonical(after?.keywords ?? [])
  ) {
    if (before) db.prepare('DELETE FROM topic_fts WHERE owner=?').run(id);
    if (after)
      db.prepare('INSERT INTO topic_fts VALUES(?,?,?,?,?)').run(
        id,
        ...projection([after.topic, after.keywords?.join('\n') ?? '']),
      );
  }
  const old = new Map(before?.observations.map((item) => [item.id, item]));
  const next = new Map(after?.observations.map((item) => [item.id, item]));
  const remove = db.prepare(
    'DELETE FROM finding_fts WHERE owner=? AND observationId=?',
  );
  const insert = db.prepare('INSERT INTO finding_fts VALUES(?,?,?,?,?,?,?,?)');
  for (const key of new Set([...old.keys(), ...next.keys()])) {
    const a = old.get(key),
      b = next.get(key);
    if (
      a &&
      b &&
      a.finding === b.finding &&
      a.advice === b.advice &&
      conditions(a) === conditions(b)
    )
      continue;
    if (a) remove.run(id, key);
    if (b)
      insert.run(
        id,
        ...projection([b.finding, conditions(b), b.advice ?? '']),
        key,
      );
  }
}

type Field = 'topic' | 'keywords' | 'finding' | 'conditions' | 'advice';
interface Match {
  score: number;
  terms: Map<string, Field[]>;
}
interface Rank {
  id: string;
  priority: number;
  score: number;
  observationId?: string;
  topic?: Match;
  finding?: Match;
  matchedIds: string[];
}
function compare(a: Rank, b: Rank): number {
  return (
    a.priority - b.priority ||
    b.score - a.score ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}
function rank(db: DatabaseSync, query: string): Rank[] {
  const terms = [
    ...new Set(
      query
        .toLowerCase()
        .split(/\s+/u)
        .filter((word) => /[\p{L}\p{N}]/u.test(word)),
    ),
  ];
  if (!terms.length) return [];
  const topics = new Map<string, Match>();
  const findings = new Map<string, Map<string, Match>>();
  for (const isTopic of [true, false]) {
    const table = isTopic ? 'topic_fts' : 'finding_fts';
    const names: Field[] = isTopic
      ? ['topic', 'keywords']
      : ['finding', 'conditions', 'advice'];
    // Phrase matching alone would also match Chinese words separated by punctuation.
    const marks = names.map(
      (field, index) =>
        '((?1 IS NULL OR instr(lower(exact' +
        field +
        '),lower(?1))>0) AND instr(highlight(' +
        table +
        ',' +
        (index + 1) +
        ',char(1),char(2)),char(1))>0) AS ' +
        field,
    );
    const stmt = db.prepare(
      'SELECT owner, ' +
        (isTopic ? '' : 'observationId, ') +
        '-bm25(' +
        table +
        ') AS score,' +
        marks.join(',') +
        ' FROM ' +
        table +
        ' WHERE ' +
        table +
        ' MATCH ?2',
    );
    for (const term of terms) {
      const phrase = '"' + tokenize(term).replaceAll('"', '""') + '"';
      for (const row of stmt.iterate({
        '?1': han.test(term) ? exact(term) : null,
        '?2': phrase,
      })) {
        const matched = names.filter((field) => row[field] === 1);
        if (!matched.length) continue;
        const id = String(row.owner);
        const entries = isTopic
          ? topics
          : (findings.get(id) ?? new Map<string, Match>());
        if (!isTopic) findings.set(id, entries);
        const key = isTopic ? id : String(row.observationId);
        const item = entries.get(key) ?? {
          score: 0,
          terms: new Map<string, Field[]>(),
        };
        item.terms.set(term, matched);
        item.score += Number(row.score);
        entries.set(key, item);
      }
    }
  }
  const result: Rank[] = [];
  for (const id of new Set([...topics.keys(), ...findings.keys()])) {
    const topic = topics.get(id);
    let best: Rank | undefined;
    const matchedIds: string[] = [];
    for (const [observationId, finding] of findings.get(id) ?? []) {
      if (!terms.every((t) => finding.terms.has(t) || topic?.terms.has(t)))
        continue;
      matchedIds.push(observationId);
      const hit = {
        id,
        priority: finding.terms.size === terms.length ? 1 : 2,
        score: finding.score,
        observationId,
        topic,
        finding,
        matchedIds,
      };
      if (
        !best ||
        compare(hit, best) < 0 ||
        (compare(hit, best) === 0 && observationId < best.observationId!)
      )
        best = hit;
    }
    if (best) result.push(best);
    else if (topic?.terms.size === terms.length)
      result.push({ id, priority: 3, score: topic.score, topic, matchedIds });
  }
  return result.sort(compare);
}

function excerpt(text: string, terms: string[]): string {
  const lower = text.toLowerCase();
  const pos =
    terms.map((term) => lower.indexOf(term)).find((index) => index >= 0) ?? 0;
  const start = Math.max(0, pos - 60);
  return (
    (start ? '…' : '') +
    text.slice(start, start + 220) +
    (text.length > start + 220 ? '…' : '')
  );
}
function summary(hit: Rank | undefined, observations: Observation[]): string {
  const count =
    observations.length + ' finding' + (observations.length === 1 ? '' : 's');
  if (!hit) return count + ' · ' + excerpt(observations[0].finding, []);
  const sections: string[] = [];
  for (const [word, fields] of hit.topic?.terms ?? []) {
    if (!hit.finding?.terms.has(word))
      sections.push(
        (fields.includes('topic') ? 'Topic' : 'Alias') + ' “' + word + '”',
      );
  }
  if (!hit.finding) return [...sections, count].join(' · ');
  const item = observations.find((obs) => obs.id === hit.observationId)!;
  const words = (field: Field): string[] =>
    [...hit.finding!.terms]
      .filter(([, fields]) => fields.includes(field))
      .map(([word]) => word);
  const result = excerpt(item.finding, words('finding'));
  sections.push(hit.priority === 2 ? 'Finding: ' + result : result);
  if (words('conditions').length)
    sections.push(
      'Conditions: ' + excerpt(conditions(item), words('conditions')),
    );
  if (words('advice').length)
    sections.push('Advice: ' + excerpt(item.advice!, words('advice')));
  return sections.join(' · ');
}

export { pageSize };
export function searchExperiences(
  db: DatabaseSync,
  query: string | undefined,
  offset: number,
  selected?: string,
): {
  matches: number;
  items: (MemoryHit & { count: number })[];
  matchedIds: string[];
} {
  const ranked = query === undefined ? undefined : rank(db, query);
  const lookup = db.prepare(
    'SELECT id,topic,observations FROM experiences WHERE id=?',
  );
  const hits = ranked?.slice(offset, offset + pageSize);
  const rows = hits
    ? hits.map((hit) => lookup.get(hit.id)!)
    : db
        .prepare(
          'SELECT id,topic,observations FROM experiences ORDER BY topic,id LIMIT ? OFFSET ?',
        )
        .all(pageSize, offset);
  const items = rows.map((row, index) => {
    const observations = readFindings(
      JSON.parse(nonempty(row.observations, 'Observations')),
    );
    return {
      id: String(row.id),
      topic: String(row.topic),
      count: observations.length,
      summary: summary(hits?.[index], observations),
    };
  });
  return {
    matches:
      ranked?.length ??
      Number(db.prepare('SELECT count(*) AS n FROM experiences').get()!.n),
    items,
    matchedIds:
      ranked?.find((hit) => hit.id === (selected ?? items[0]?.id))
        ?.matchedIds ?? [],
  };
}
