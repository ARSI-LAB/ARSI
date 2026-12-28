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

import type { JsonObject, JsonValue } from '../../contracts/index.js';
import type {
  Experience,
  Observation,
} from '../../contracts/models/experience.js';
import { digest, object, string, strings } from '../../shared/json.js';
import {
  fields,
  readFinding,
  readTopic,
  topicKey,
} from '../../shared/experience.js';
import {
  ExperienceLibrary,
  validateTopics,
  type LibraryState,
} from '../storage/experience-library.js';
import { PersistenceError } from '../storage/persistence-error.js';
import { memoryProjection } from './memory-visibility.js';

export function objects(
  input: JsonValue | undefined,
  field: string,
): JsonObject[] {
  if (!Array.isArray(input)) throw new Error('Expected ' + field + ' array');
  return input.map((value) => object(value, field));
}

/** An Organizer can route or deduplicate verified findings. It cannot supply findings, references or measurements of its own. */
export function organize(
  state: LibraryState,
  report: JsonObject,
  verified: JsonObject[],
  updatedAt: string,
): LibraryState {
  const topics = new Map(
    state.topics.map((item) => [item.id, structuredClone(item)]),
  );
  const updates = objects(report.topics, 'topics');
  const targets = new Set<string>();
  const assigned = new Set<string>();
  const moved = new Set<string>();
  for (const item of updates) {
    const id = string(item.id);
    if (targets.has(id)) throw new Error('Duplicate topic ID: ' + id);
    targets.add(id);
  }
  for (const item of updates) {
    const { id: raw, findings, move, merge, ...meta } = item;
    const id = string(raw);
    const existing = topics.get(id);
    const target: Experience = {
      id,
      ...readTopic({
        ...meta,
        keywords: meta.keywords ?? existing?.keywords ?? [],
      }),
      observations: existing?.observations ?? [],
    };
    if (!target.category || !target.summary || /[\r\n]/.test(target.category))
      throw new Error('Provide a category and one-line summary');
    topics.set(id, target);
    for (const sourceId of strings(merge ?? [])) {
      const from = topics.get(sourceId);
      if (!from || targets.has(sourceId))
        throw new Error('Invalid merge source: ' + sourceId);
      target.observations.push(...from.observations);
      target.keywords = [
        ...new Set([
          ...(target.keywords ?? []),
          from.topic,
          ...(from.keywords ?? []),
        ]),
      ];
      topics.delete(sourceId);
    }
    for (const observationId of strings(move ?? [])) {
      const owner = [...topics.values()].find((t) =>
        t.observations.some((f) => f.id === observationId),
      );
      if (!owner || owner === target || moved.has(observationId))
        throw new Error('Invalid finding move: ' + observationId);
      moved.add(observationId);
      const index = owner.observations.findIndex((f) => f.id === observationId);
      target.observations.push(...owner.observations.splice(index, 1));
      if (!owner.observations.length && !targets.has(owner.id))
        topics.delete(owner.id);
    }
    for (const key of strings(findings)) {
      const candidate = verified.find((f) => f.id === key);
      if (!candidate || assigned.has(key))
        throw new Error('Unknown or repeated finding: ' + key);
      assigned.add(key);
      const { id: _id, ...content } = candidate;
      const value = readFinding(content);
      const match = target.observations.find(
        (o) =>
          o.finding === value.finding &&
          digest(o.conditions ?? {}) === digest(value.conditions ?? {}) &&
          o.advice === value.advice,
      );
      if (match) {
        const union = new Set([
          ...(match.evidence ?? []),
          ...(value.evidence ?? []),
        ]);
        if (union.size !== (match.evidence?.length ?? 0)) {
          match.evidence = [...union];
          match.updatedAt = updatedAt;
        }
      } else {
        const observation: Observation = {
          ...value,
          id: 'F-' + digest(value).slice(0, 24),
          updatedAt,
        };
        target.observations.push(observation);
      }
    }
  }
  const items = [...topics.values()].sort((a, b) => a.id.localeCompare(b.id));
  validateTopics(items);
  const categories =
    report.categories === undefined
      ? [
          ...new Set([
            ...state.categories,
            ...items.flatMap((t) => t.category ?? []),
          ]),
        ]
      : strings(report.categories);
  if (
    new Set(categories.map(topicKey)).size !== categories.length ||
    items.some((t) => t.category && !categories.includes(t.category))
  )
    throw new Error(
      'The proposed directory omits a topic category or repeats one',
    );
  return { categories, topics: items };
}

export function checkFinding(raw: JsonObject): void {
  fields(raw, ['finding', 'conditions', 'advice', 'evidence']);
  const finding = readFinding(raw);
  if (
    !Object.keys(finding.conditions ?? {}).length ||
    !finding.evidence?.length
  )
    throw new Error('Findings require conditions and evidence');
  if (digest(raw) !== digest(memoryProjection(raw, 'training')))
    throw new Error('Remove private data and machine paths from findings');
}

export function publicationVersion(
  lib: ExperienceLibrary,
  operation: string,
  request: string,
): string | undefined {
  const value = lib.head().receipts[operation];
  if (value === undefined) return;
  const receipt = object(value);
  if (receipt.request !== request)
    throw new Error('Conflicting Global Memory publication receipt');
  const version = string(receipt.version);
  lib.snapshot(version);
  return version;
}

export function publish(
  lib: ExperienceLibrary,
  operation: string,
  draft: JsonObject,
  verify: () => void,
): string {
  const request = digest(draft);
  const recovered = publicationVersion(lib, operation, request);
  if (recovered) return recovered;
  const expected = draft.base === null ? null : string(draft.base);
  const desired = organize(
    lib.snapshot(expected),
    object(draft.report),
    objects(draft.findings, 'findings'),
    string(draft.updatedAt),
  );
  try {
    lib.write(
      (state) => {
        verify();
        Object.assign(state, desired);
      },
      { id: operation, request, expected },
    );
  } catch (error) {
    const confirmed = publicationVersion(lib, operation, request);
    if (confirmed) return confirmed;
    if (
      error instanceof Error &&
      'code' in error &&
      typeof error.code === 'string' &&
      /^E[A-Z]+$/.test(error.code)
    )
      throw new PersistenceError(error);
    throw error;
  }
  return string(publicationVersion(lib, operation, request));
}
