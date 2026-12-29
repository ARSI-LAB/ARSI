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
import type { LibraryState } from '../storage/experience-library.js';
import type {
  Experience,
  MemoryMaterial,
} from '../../contracts/models/experience.js';
import {
  fields,
  nonempty,
  readFindings,
  readTopic,
  stringList,
  topicKey,
} from '../../shared/experience.js';
import { canonical, json } from '../../shared/json.js';
import {
  ExperienceLibrary,
  allExperiences,
  saveExperiences,
  verifyMaterial,
  validateTopics,
} from '../storage/experience-library.js';
import { atomic } from '../storage/index.js';
import { reachableMaterials } from '../storage/memory-candidates.js';
import { findingContent } from './experience-edits.js';

export interface MemoryBundle {
  experiences: Experience[];
  categories: string[];
  materials: Record<string, MemoryMaterial>;
}
function parseExperience(value: unknown): Experience {
  const { id, observations, ...topic } = fields(value, [
    'id',
    'topic',
    'category',
    'summary',
    'keywords',
    'observations',
  ]);
  return {
    id: nonempty(id, 'Memory ID'),
    ...readTopic(topic),
    observations: readFindings(observations),
  };
}

export function materialRefs(items: Experience[]): Set<string> {
  return new Set(
    items.flatMap((item) =>
      item.observations.flatMap((obs) => obs.evidence ?? []),
    ),
  );
}

export { validateTopics } from '../storage/experience-library.js';

export function parseBundle(value: unknown): MemoryBundle {
  json(value);
  const {
    experiences,
    materials,
    categories = [],
  } = fields(value, ['categories', 'experiences', 'materials']);
  if (!Array.isArray(experiences))
    throw new Error('Expected an experiences list.');
  const items = experiences
    .map(parseExperience)
    .sort((a, b) => a.id.localeCompare(b.id));
  validateTopics(items);
  const data = fields(materials);
  const checked = reachableMaterials(materialRefs(items), (ref) => {
    if (!Object.hasOwn(data, ref)) throw new Error('Missing material ' + ref);
    return verifyMaterial(ref, data[ref]);
  });
  if (Object.keys(data).length !== Object.keys(checked).length)
    throw new Error('Bundle contains unreferenced material.');
  const names = stringList(categories, 'Categories');
  if (
    new Set(names.map(topicKey)).size !== names.length ||
    names.some((n) => /[\r\n]/.test(n))
  )
    throw new Error('Invalid or duplicate Memory category');
  return { experiences: items, materials: checked, categories: names };
}
export function snapshotLibrary(lib: ExperienceLibrary): MemoryBundle {
  const { topics: experiences, categories } = lib.snapshot();
  const materials = reachableMaterials(materialRefs(experiences), (ref) =>
    lib.material(ref),
  );
  return parseBundle({ experiences, materials, categories });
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

export function applyTopics(
  db: LibraryState,
  lib: ExperienceLibrary,
  before: Experience[],
  after: Experience[],
): void {
  validateTopics(after);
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
    const categories = replace
      ? bundle.categories
      : [...new Set([...db.categories, ...bundle.categories])];
    const changed =
      canonical(db.categories) !== canonical(categories) ||
      canonical(before) !== canonical(after);
    db.categories = categories;
    applyTopics(db, lib, before, after);
    return {
      library: lib.name,
      topics: after.length,
      changed,
    };
  });
}
export async function importMemory(
  lib: ExperienceLibrary,
  path: string,
  replace = false,
): Promise<{ library: string; topics: number; changed: boolean }> {
  const data = fields(JSON.parse(await readFile(path, 'utf8')));
  // Offline exports from the previous implementation can be imported once.
  // Discard graph edges at the file boundary. Live sync accepts only versioned bundles.
  if (data.categories === undefined && Array.isArray(data.experiences)) {
    data.experiences = data.experiences.map((raw) => {
      const { relations: _edges, ...item } = fields(raw);
      return item;
    });
  }
  return importBundle(lib, data, replace);
}
