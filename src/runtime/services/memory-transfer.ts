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

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type {
  Experience,
  MemoryMaterial,
} from '../../contracts/models/experience.js';
import {
  fields,
  nonempty,
  readFindings,
  readTopic,
  topicKey,
} from '../../shared/experience.js';
import { canonical, json } from '../../shared/json.js';
import {
  ExperienceLibrary,
  allExperiences,
  saveExperiences,
  verifyMaterial,
} from '../storage/experience-library.js';
import { atomic } from '../storage/index.js';
import { findingContent } from './experience-graph.js';

export interface MemoryBundle {
  experiences: Experience[];
  materials: Record<string, MemoryMaterial>;
}
function uuid(value: unknown): string {
  const id = nonempty(value, 'Memory ID');
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id))
    throw new Error('Expected a UUID for each experience and observation.');
  return id;
}
function parseExperience(value: unknown): Experience {
  const item = fields(value, [
    'id',
    'topic',
    'keywords',
    'observations',
    'relations',
  ]);
  const relations = item.relations ?? [];
  if (!Array.isArray(relations) || item.relations === null)
    throw new Error('Invalid outgoing relations.');
  return {
    id: uuid(item.id),
    ...readTopic({ topic: item.topic, keywords: item.keywords }),
    observations: readFindings(item.observations),
    relations: relations
      .map((raw) => {
        const edge = fields(raw, ['to', 'reason']);
        return {
          to: uuid(edge.to),
          reason: nonempty(edge.reason, 'Relation reason'),
        };
      })
      .sort((a, b) => a.to.localeCompare(b.to)),
  };
}

export function materialRefs(items: Experience[]): Set<string> {
  return new Set(
    items.flatMap((item) =>
      item.observations.flatMap((obs) => obs.evidence ?? []),
    ),
  );
}

export function validateGraph(items: Experience[]): void {
  const ids = new Set(items.map((item) => item.id));
  const names = new Set<string>(),
    observations = new Set<string>();
  if (ids.size !== items.length) throw new Error('Duplicate experience ID.');
  for (const item of items) {
    const key = topicKey(item.topic);
    if (names.has(key)) throw new Error('Duplicate topic: ' + item.topic);
    names.add(key);
    if (!item.observations.length)
      throw new Error('A topic needs at least one finding.');
    for (const obs of item.observations) {
      uuid(obs.id);
      if (observations.has(obs.id))
        throw new Error(
          'Duplicate observation ID or conflicting owner: ' + obs.id,
        );
      observations.add(obs.id);
    }
    const outgoing = new Set<string>();
    for (const link of item.relations) {
      if (link.to === item.id || !ids.has(link.to) || outgoing.has(link.to))
        throw new Error(
          'Invalid or duplicate relation from ' + item.id + ' to ' + link.to,
        );
      outgoing.add(link.to);
    }
  }
}

/** Both Git and offline transport validate the complete graph before installing any of it. */
export function parseBundle(value: unknown): MemoryBundle {
  json(value);
  const { experiences, materials } = fields(value, [
    'experiences',
    'materials',
  ]);
  if (!Array.isArray(experiences))
    throw new Error('Expected an experiences list.');
  const items = experiences
    .map(parseExperience)
    .sort((a, b) => a.id.localeCompare(b.id));
  validateGraph(items);
  const data = fields(materials);
  const expected = materialRefs(items);
  const checked: Record<string, MemoryMaterial> = {};
  for (const ref of expected) {
    if (!Object.hasOwn(data, ref)) throw new Error('Missing material ' + ref);
    checked[ref] = verifyMaterial(ref, data[ref]);
  }
  if (Object.keys(data).length !== expected.size)
    throw new Error('Bundle contains unreferenced material.');
  return { experiences: items, materials: checked };
}
export function snapshotLibrary(lib: ExperienceLibrary): MemoryBundle {
  const experiences = lib.read(allExperiences) ?? [];
  const materials = Object.fromEntries(
    [...materialRefs(experiences)].map((ref) => [ref, lib.material(ref)]),
  );
  return parseBundle({ experiences, materials });
}
export async function exportMemory(
  lib: ExperienceLibrary,
  path: string,
): Promise<{ library: string; topics: number; materials: number }> {
  const data = snapshotLibrary(lib);
  await atomic(path, data);
  return {
    library: lib.name,
    topics: data.experiences.length,
    materials: Object.keys(data.materials).length,
  };
}

function comparable(item: Experience): string {
  return canonical({
    ...item,
    observations: item.observations
      .map((obs) => ({ id: obs.id, ...findingContent(obs) }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  });
}
function combine(local: Experience[], incoming: Experience[]): Experience[] {
  const items = new Map(local.map((item) => [item.id, item]));
  for (const item of incoming) {
    const existing = items.get(item.id);
    if (!existing) {
      items.set(item.id, item);
      continue;
    }
    if (comparable(existing) !== comparable(item))
      throw new Error('Conflicting content for experience ' + item.id);
    const timestamps = new Map(
      item.observations.map((obs) => [obs.id, obs.updatedAt]),
    );
    items.set(item.id, {
      ...existing,
      observations: existing.observations.map((obs) => {
        const updatedAt = timestamps.get(obs.id)!;
        return Date.parse(updatedAt) > Date.parse(obs.updatedAt)
          ? { ...obs, updatedAt }
          : obs;
      }),
    });
  }
  return [...items.values()];
}

export function applyGraph(
  db: DatabaseSync,
  lib: ExperienceLibrary,
  before: Experience[],
  after: Experience[],
): void {
  validateGraph(after);
  for (const ref of materialRefs(after)) lib.material(ref);
  saveExperiences(db, before, after);
}
export function importBundle(
  lib: ExperienceLibrary,
  raw: unknown,
  replace = false,
): { library: string; topics: number; changed: boolean } {
  const bundle = parseBundle(raw);
  const assertUnbound = (): void => {
    if (replace && existsSync(join(lib.path('shared'), 'binding.json')))
      throw new Error('Cannot replace a library bound to a shared repository.');
  };
  assertUnbound();
  for (const material of Object.values(bundle.materials))
    lib.saveMaterial(material);
  return lib.write((db) => {
    assertUnbound();
    const before = allExperiences(db);
    const after = replace
      ? bundle.experiences
      : combine(before, bundle.experiences);
    applyGraph(db, lib, before, after);
    return {
      library: lib.name,
      topics: after.length,
      changed: canonical(before) !== canonical(after),
    };
  });
}
export async function importMemory(
  lib: ExperienceLibrary,
  path: string,
  replace = false,
): Promise<{ library: string; topics: number; changed: boolean }> {
  return importBundle(lib, JSON.parse(await readFile(path, 'utf8')), replace);
}
