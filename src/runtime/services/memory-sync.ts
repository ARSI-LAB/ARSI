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

import type { JsonObject } from '../../contracts/index.js';
import { canonical, object, digest } from '../../shared/json.js';
import {
  allExperiences,
  ExperienceLibrary,
} from '../storage/experience-library.js';
import { MemoryGit } from '../storage/memory-git.js';
import {
  mergeMemory,
  resolveShared,
  type SharedConflict,
} from './memory-merge.js';
import {
  applyTopics,
  parseBundle,
  snapshotLibrary,
  type MemoryBundle,
} from './memory-transfer.js';

function files(bundle: MemoryBundle): Map<string, unknown> {
  const data = new Map<string, unknown>();
  data.set('catalog/index.json', {
    categories: bundle.categories,
    version: digest(bundle),
  });
  for (const item of bundle.experiences)
    data.set('experiences/' + item.id + '.json', item);
  for (const [ref, material] of Object.entries(bundle.materials))
    data.set('evidence/' + ref + '.json', material);
  return data;
}
async function load(git: MemoryGit, rev: string | null): Promise<MemoryBundle> {
  let catalog: JsonObject | undefined;
  const experiences: unknown[] = [],
    materials: Record<string, unknown> = {};
  if (rev)
    for (const [path, content] of await git.files(rev)) {
      if (path === 'catalog/index.json') catalog = object(content);
      else if (path.startsWith('evidence/'))
        materials[path.slice('evidence/'.length, -5)] = content;
      else {
        if (path !== 'experiences/' + object(content).id + '.json')
          throw new Error('Shared experience ID does not match its file.');
        experiences.push(content);
      }
    }
  const bundle = parseBundle({
    experiences,
    materials,
    categories: catalog?.categories ?? [],
  });
  if (rev && digest(bundle) !== catalog?.version)
    throw new Error(
      'Shared Global Memory version mismatch. Use a dedicated versioned branch.',
    );
  return bundle;
}

/** One sync session per trigger. No model runs under the publication lock. */
export class MemorySync {
  readonly warnings: string[] = [];
  readonly conflicts = new Map<string, SharedConflict>();
  private readonly git: MemoryGit;
  private retried = false;
  private pulled?: {
    head: string | null;
    remote: MemoryBundle;
    base: string | null;
  };
  constructor(
    private readonly lib: ExperienceLibrary,
    remote: string,
    private readonly maxBytes: number,
    branch?: string,
    private readonly signal?: AbortSignal,
  ) {
    this.git = new MemoryGit(lib, remote, branch, signal);
  }
  async pull(): Promise<void> {
    this.pulled = undefined;
    this.conflicts.clear();
    await this.git.exclusive(async () => {
      const base = await this.git.base(),
        head = await this.git.fetch();
      if (base && (!head || !(await this.git.contains(head, base))))
        throw new Error(
          'The shared Memory branch was deleted or rewritten. Local changes retained.',
        );
      const remote = await load(this.git, head);
      const original = base === head ? remote : await load(this.git, base);
      for (const [ref, material] of Object.entries(remote.materials)) {
        if (Buffer.byteLength(canonical(material)) > this.maxBytes)
          this.warnings.push(
            'Remote material exceeds evidence.maxMaterialBytes and was retained: ' +
              ref,
          );
        this.lib.saveMaterial(material);
      }
      const result = this.lib.write((db) => {
        const local = allExperiences(db);
        if (canonical(db.categories) === canonical(original.categories))
          db.categories = remote.categories;
        else if (
          canonical(remote.categories) !== canonical(original.categories) &&
          canonical(db.categories) !== canonical(remote.categories)
        )
          throw new Error(
            'Conflicting Global Memory category edits. Local version retained.',
          );
        const merged = mergeMemory(
          original.experiences,
          local,
          remote.experiences,
        );
        this.signal?.throwIfAborted();
        applyTopics(db, this.lib, local, merged.items);
        return merged;
      });
      for (const conflict of result.conflicts)
        this.conflicts.set(conflict.ref, conflict);
      if (!this.conflicts.size && head && head !== base)
        await this.git.advance(head);
      this.pulled = { head, remote, base: this.conflicts.size ? base : head };
    });
  }
  /** The conflict ref hashes all three sides. resolveShared rechecks the current local objects. */
  restoreResolution({ conflictRef, resolution }: JsonObject): void {
    if (
      typeof conflictRef === 'string' &&
      this.conflicts.has(conflictRef) &&
      (resolution === 'local' || resolution === 'remote')
    )
      this.resolve(conflictRef, resolution);
  }
  resolve(ref: string, choice: 'local' | 'remote'): void {
    const conflict = this.conflicts.get(ref);
    if (!conflict) throw new Error('Missing shared conflict. Read it again.');
    this.lib.write((db) => {
      this.signal?.throwIfAborted();
      const local = allExperiences(db);
      const after = resolveShared(local, conflict, choice);
      applyTopics(db, this.lib, local, after);
    });
    this.conflicts.delete(ref);
  }
  async publish(
    organize?: (sync: MemorySync) => Promise<void>,
  ): Promise<'skipped' | 'unchanged' | 'pushed'> {
    for (;;) {
      const state = this.pulled;
      if (!state || this.conflicts.size) return 'skipped';
      const outcome = await this.git.exclusive(async () => {
        if ((await this.git.base()) !== state.base) return 'retry';
        const data = snapshotLibrary(this.lib);
        const oversized = Object.entries(data.materials).filter(
          ([ref, material]) =>
            !Object.hasOwn(state.remote.materials, ref) &&
            Buffer.byteLength(canonical(material)) > this.maxBytes,
        );
        if (oversized.length)
          throw new Error(
            'Push paused. New files exceed evidence.maxMaterialBytes: ' +
              oversized.map(([ref]) => 'evidence/' + ref + '.json').join(', '),
          );
        if (state.head && state.base !== state.head)
          await this.git.advance(state.head);
        if (canonical(data) === canonical(state.remote)) return 'unchanged';
        const commit = await this.git.commit(files(data), state.head);
        try {
          await this.git.push(commit);
        } catch (error) {
          this.signal?.throwIfAborted();
          // Reconcile an ambiguous publish before creating or pushing another commit.
          const head = await this.git.fetch();
          if (!head || !(await this.git.contains(head, commit))) {
            if (this.retried) throw error;
            return 'retry';
          }
        }
        await this.git.advance(commit);
        return 'pushed';
      });
      if (outcome !== 'retry') return outcome;
      if (this.retried)
        throw new Error('Concurrent Memory sync. Local changes retained.');
      this.retried = true;
      await this.pull();
      if (this.conflicts.size) await organize?.(this);
    }
  }
}
