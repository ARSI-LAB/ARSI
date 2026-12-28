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
  Experience,
  Observation,
  Topic,
} from '../../contracts/models/experience.js';
import { digest } from '../../shared/json.js';
import { topicKey } from '../../shared/experience.js';
import { findingContent, MemoryConflict } from './experience-edits.js';
import { validateTopics } from './memory-transfer.js';

type Atom =
  | { kind: 'topic'; id: string; value: Topic }
  | { kind: 'observation'; id: string; value: Observation };
type Parts = Map<string, Atom>;
export interface SharedConflict {
  ref: string;
  reason: string;
  base: Atom[];
  local: Atom[];
  remote: Atom[];
}

function parts(items: Experience[]): Parts {
  const map: Parts = new Map();
  for (const { id, observations, ...topic } of items) {
    map.set('topic/' + id, { kind: 'topic', id, value: topic });
    for (const value of observations)
      map.set('observation/' + value.id, { kind: 'observation', id, value });
  }
  return map;
}
function hash(value?: Atom): string {
  if (!value) return 'absent';
  return digest(
    value.kind === 'observation'
      ? { ...value, value: findingContent(value.value) }
      : value,
  );
}
function latest(a?: Atom, b?: Atom): Atom | undefined {
  if (
    a?.kind === 'observation' &&
    b?.kind === 'observation' &&
    Date.parse(b.value.updatedAt) > Date.parse(a.value.updatedAt)
  )
    return b;
  return a;
}
function experiences(partsById: Parts): Experience[] {
  const result = new Map<string, Experience>();
  for (const item of partsById.values())
    if (item.kind === 'topic')
      result.set(item.id, {
        ...item.value,
        id: item.id,
        observations: [],
      });
  for (const item of partsById.values()) {
    const owner = result.get(item.id);
    if (!owner) throw new Error('Missing Memory topic ' + item.id);
    if (item.kind === 'observation') owner.observations.push(item.value);
  }
  const items = [...result.values()].sort((a, b) => a.id.localeCompare(b.id));
  validateTopics(items);
  return items;
}
function assign(map: Parts, key: string, value: Atom | undefined): void {
  if (value) map.set(key, value);
  else map.delete(key);
}
function invalidTopics(partsById: Parts): Set<string> {
  const invalid = new Set<string>();
  const owners = new Set<string>();
  const names = new Map<string, string>();
  for (const { id, kind, value } of partsById.values()) {
    if (!partsById.has('topic/' + id)) invalid.add(id);
    if (kind === 'observation') owners.add(id);
    if (kind === 'topic') {
      const name = topicKey(value.topic);
      const existing = names.get(name);
      if (existing) invalid.add(existing).add(id);
      names.set(name, id);
    }
  }
  for (const item of partsById.values())
    if (item.kind === 'topic' && !owners.has(item.id)) invalid.add(item.id);
  return invalid;
}
function selected(partsById: Parts, keys: string[]): Atom[] {
  return keys.flatMap((key) => partsById.get(key) ?? []);
}

/** Three-way reconciliation by stable object identity, including moves between topic files. */
export function mergeMemory(
  base: Experience[],
  local: Experience[],
  remote: Experience[],
): { items: Experience[]; conflicts: SharedConflict[] } {
  const original = parts(base),
    here = parts(local),
    there = parts(remote);
  const keys = [
    ...new Set([...here.keys(), ...there.keys(), ...original.keys()]),
  ];
  const partsById: Parts = new Map();
  const conflicts = new Set<string>();
  for (const key of keys) {
    const a = here.get(key),
      b = there.get(key),
      prior = original.get(key);
    if (hash(a) === hash(b)) assign(partsById, key, latest(a, b));
    else if (hash(a) === hash(prior)) assign(partsById, key, b);
    else if (hash(b) === hash(prior)) assign(partsById, key, a);
    else {
      conflicts.add(key);
      assign(partsById, key, a);
    }
  }
  // If accepting a deletion or move would break the partsById, defer the connected changes together.
  const blocked = new Set<string>();
  for (
    let invalid = invalidTopics(partsById);
    invalid.size;
    invalid = invalidTopics(partsById)
  ) {
    const count = blocked.size;
    for (const key of keys) {
      const touches = [here.get(key), there.get(key), original.get(key)].some(
        (item) => item && invalid.has(item.id),
      );
      if (!touches || hash(here.get(key)) === hash(there.get(key))) continue;
      assign(partsById, key, here.get(key));
      conflicts.delete(key);
      blocked.add(key);
    }
    if (blocked.size === count)
      throw new Error('Unable to reconcile invalid shared topics.');
  }
  const describe = (keys: string[], reason: string): SharedConflict => {
    const sides = {
      base: selected(original, keys),
      local: selected(here, keys),
      remote: selected(there, keys),
    };
    return { ref: 'shared-' + digest(sides), reason, ...sides };
  };
  const result = [...conflicts].map((key) =>
    describe([key], 'Concurrent edits to ' + key),
  );
  if (blocked.size)
    result.push(
      describe(
        [...blocked],
        'Changes would leave a duplicate, missing or empty topic.',
      ),
    );
  return { items: experiences(partsById), conflicts: result };
}

function keyOf(item: Atom): string {
  if (item.kind === 'topic') return 'topic/' + item.id;
  return 'observation/' + item.value.id;
}
export function resolveShared(
  items: Experience[],
  conflict: SharedConflict,
  choice: 'local' | 'remote',
): Experience[] {
  const partsById = parts(items);
  const local = new Map(conflict.local.map((value) => [keyOf(value), value]));
  const keys = new Set(
    [...conflict.base, ...conflict.local, ...conflict.remote].map(keyOf),
  );
  for (const key of keys) {
    if (hash(partsById.get(key)) !== hash(local.get(key)))
      throw new MemoryConflict(
        'The local side of this shared conflict changed. Read it again.',
      );
    if (choice === 'remote') partsById.delete(key);
  }
  if (choice === 'remote')
    for (const item of conflict.remote) partsById.set(keyOf(item), item);
  return experiences(partsById);
}
