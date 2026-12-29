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

import { randomUUID } from 'node:crypto';
import type { LibraryState } from '../storage/experience-library.js';
import type {
  Experience,
  ExperienceDetail,
  Finding,
  MemoryWrite,
  Observation,
  Topic,
} from '../../contracts/models/experience.js';
import { readFinding, readTopic, topicKey } from '../../shared/experience.js';
import { digest } from '../../shared/json.js';
import {
  ExperienceLibrary,
  readExperience,
  saveExperiences,
} from '../storage/experience-library.js';

export class MemoryConflict extends Error {
  readonly statusCode = 409;
  constructor(
    message: string,
    readonly existingId?: string,
  ) {
    super(message);
  }
}
function conflict(message: string): never {
  throw new MemoryConflict(message);
}
export function findingContent(item: Finding): Finding {
  return readFinding({
    finding: item.finding,
    conditions: item.conditions,
    advice: item.advice,
    evidence: item.evidence?.slice().sort(),
  });
}
function topicHash(topic: Topic): string {
  return digest(
    readTopic({
      topic: topic.topic,
      keywords: topic.keywords,
      category: topic.category,
      summary: topic.summary,
    }),
  );
}
function incidentHash(item: Experience): string {
  return digest({
    topic: topicHash(item),
    observations: item.observations
      .map((o) => [o.id, digest(findingContent(o))])
      .sort(),
  });
}
interface Seen {
  topic?: string;
  observations: Map<string, string>;
  whole?: string;
}

/** One private read set per Agent invocation. Dashboard forms supply the original object instead. */
export class MemoryReads {
  private readonly versions = new Map<string, Seen>();
  observe(
    id: string,
    original: {
      topic?: Topic;
      observations?: Omit<Observation, 'updatedAt'>[];
    },
    whole?: string,
  ): void {
    this.versions.set(id, {
      topic: original.topic && topicHash(original.topic),
      observations: new Map(
        original.observations?.map((o) => [o.id, digest(findingContent(o))]),
      ),
      whole,
    });
  }
  remember(item: ExperienceDetail): void {
    this.observe(
      item.id,
      {
        topic: item,
        observations: item.observations,
      },
      incidentHash(item),
    );
  }
  get(id: string): Seen {
    const seen = this.versions.get(id);
    if (!seen) throw new Error('Read topic ' + id + ' before editing it.');
    return seen;
  }
  forget(ids: Iterable<string>): void {
    for (const id of ids) this.versions.delete(id);
  }
}

export interface WriteReceipt {
  id: string;
  observationIds: string[];
  changed: boolean;
}
function requireTopic(db: LibraryState, id: string): Experience {
  return (
    readExperience(db, id) ??
    conflict('This topic no longer exists. Refresh the library.')
  );
}
function checkWhole(item: Experience, reads: MemoryReads): void {
  if (reads.get(item.id).whole !== incidentHash(item))
    conflict('The topic or its findings changed. Read it again.');
}
export function removeExperience(
  lib: ExperienceLibrary,
  reads: MemoryReads,
  id: string,
  verify?: () => void,
): void {
  try {
    lib.write((db) => {
      const item = requireTopic(db, id);
      checkWhole(item, reads);
      verify?.();
      saveExperiences(db, [item], []);
    });
  } finally {
    reads.forget([id]);
  }
}

/** Resolve evidence before entering this short transaction. Reads and comparisons use the latest committed version. */
export function writeExperience(
  lib: ExperienceLibrary,
  reads: MemoryReads,
  write: MemoryWrite,
  verify?: () => void,
): WriteReceipt {
  const id = write.id ?? randomUUID();
  const touched = new Set<string>([id]);
  try {
    return lib.write((db) => {
      const before = new Map<string, Experience>();
      const current = new Map<string, Experience>();
      const deleted = new Set<string>();
      const load = (key: string): Experience => {
        if (deleted.has(key)) throw new Error('Topic was already merged.');
        const existing = current.get(key);
        if (existing) return existing;
        const item = requireTopic(db, key);
        before.set(key, structuredClone(item));
        current.set(key, item);
        return item;
      };
      const target: Experience = write.id
        ? load(id)
        : {
            id,
            ...readTopic({
              topic: write.topic,
              keywords: write.keywords,
              category: write.category,
              summary: write.summary,
            }),
            observations: [],
          };
      current.set(id, target);
      const seen = write.id ? reads.get(id) : undefined;
      const observationIds: string[] = [];
      const checkObservation = (
        owner: Experience,
        observationId: string,
      ): Observation => {
        const original = before
          .get(owner.id)
          ?.observations.find((o) => o.id === observationId);
        const item = owner.observations.find((o) => o.id === observationId);
        if (
          !item ||
          !original ||
          reads.get(owner.id).observations.get(observationId) !==
            digest(findingContent(original))
        )
          conflict(
            'This finding or its evidence changed, moved or was removed. Read it again.',
          );
        return item;
      };
      for (const change of write.changes) {
        switch (change.op) {
          case 'update_topic': {
            if (seen && seen.topic !== topicHash(before.get(id)!))
              conflict('The topic name or aliases changed.');
            const next = readTopic({
              topic: change.set.topic ?? target.topic,
              keywords: change.set.keywords ?? target.keywords,
              category: change.set.category ?? target.category,
              summary: change.set.summary ?? target.summary,
            });
            delete target.keywords;
            Object.assign(target, next);
            break;
          }
          case 'add_observation': {
            const value = readFinding(change.observation);
            const hash = digest(findingContent(value));
            const existing = target.observations.find(
              (item) => digest(findingContent(item)) === hash,
            );
            if (existing) {
              observationIds.push(existing.id);
              break;
            }
            const observationId = randomUUID();
            target.observations.push({
              id: observationId,
              ...value,
              updatedAt: new Date().toISOString(),
            });
            observationIds.push(observationId);
            break;
          }
          case 'update_observation': {
            const item = checkObservation(target, change.observationId);
            observationIds.push(item.id);
            const remove = change.removeEvidence ?? [];
            if (remove.some((ref) => !item.evidence?.includes(ref)))
              throw new Error('Cannot detach unknown evidence.');
            const next = { ...item, ...change.set };
            const value = readFinding({
              finding: next.finding,
              conditions: next.conditions ?? undefined,
              advice: next.advice ?? undefined,
              evidence: [
                ...(item.evidence ?? []).filter((ref) => !remove.includes(ref)),
                ...(change.addEvidence ?? []),
              ],
            });
            if (
              digest(findingContent(value)) !== digest(findingContent(item))
            ) {
              target.observations[target.observations.indexOf(item)] = {
                id: item.id,
                ...value,
                updatedAt: new Date().toISOString(),
              };
            }
            break;
          }
          case 'remove_observation': {
            const item = checkObservation(target, change.observationId);
            observationIds.push(item.id);
            target.observations.splice(target.observations.indexOf(item), 1);
            break;
          }
          case 'move_observation':
          case 'merge_experience': {
            const source = load(change.fromId);
            if (source === target)
              throw new Error('Choose a different source topic.');
            touched.add(source.id);
            if (change.op === 'move_observation') {
              const item = checkObservation(source, change.observationId);
              source.observations.splice(source.observations.indexOf(item), 1);
              observationIds.push(item.id);
              target.observations.push(item);
              break;
            }
            checkWhole(before.get(source.id)!, reads);
            if (!seen || seen.topic !== topicHash(before.get(id)!))
              conflict('The merge target changed.');
            target.keywords = [
              ...new Set([
                ...(target.keywords ?? []),
                source.topic,
                ...(source.keywords ?? []),
              ]),
            ];
            observationIds.push(...source.observations.map((item) => item.id));
            target.observations.push(...source.observations);
            current.delete(source.id);
            deleted.add(source.id);
            break;
          }
        }
      }
      const duplicate = db.topics.find(
        (t) => t.id !== id && topicKey(t.topic) === topicKey(target.topic),
      );
      if (duplicate && !deleted.has(String(duplicate.id)))
        throw new MemoryConflict(
          'A topic with this name already exists. Read the existing topic.',
          String(duplicate.id),
        );
      for (const item of current.values()) {
        if (!item.observations.length)
          throw new Error('Keep at least one finding in this topic.');
        for (const observation of item.observations)
          for (const ref of observation.evidence ?? []) lib.material(ref);
      }
      verify?.();
      const old = [...before.values()],
        next = [...current.values()];
      saveExperiences(db, old, next);
      return { id, observationIds, changed: digest(old) !== digest(next) };
    });
  } finally {
    reads.forget(touched);
  }
}
