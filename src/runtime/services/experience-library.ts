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
  MemoryChange,
  MemoryMaterial,
  MemoryWrite,
} from '../../contracts/models/experience.js';
import {
  fields,
  nonempty,
  readFinding,
  readFindingPatch,
  readTopic,
  readTopicPatch,
  stringList,
} from '../../shared/experience.js';
import { json } from '../../shared/json.js';
import {
  candidateLinks,
  candidateManifest,
  candidateSource,
} from '../storage/memory-candidates.js';
import { ExperienceLibrary } from '../storage/experience-library.js';
import {
  MemoryReads,
  writeExperience,
  type WriteReceipt,
} from './experience-edits.js';

export { browseLibrary } from '../storage/experience-library.js';

/** Local dashboards can follow only evidence currently reachable from this library. */
export function libraryMaterial(
  directory: string,
  library: string | undefined,
  ref: string,
  request?: { candidateId?: string; path?: string },
): MemoryMaterial {
  const lib = new ExperienceLibrary(directory, library);
  if (
    !lib.read((state) =>
      state.topics.some((t) =>
        t.observations.some((f) => f.evidence?.includes(ref)),
      ),
    )
  )
    throw new Error(
      'Material is absent or no longer referenced in this library.',
    );
  const material = lib.material(ref);
  if (request?.candidateId === undefined) {
    if (request?.path !== undefined) throw new Error('Specify a candidate');
    return material;
  }
  const link = candidateLinks(material, ref).find(
    (item) => item.candidateId === request.candidateId,
  );
  if (!link?.snapshot) throw new Error('Candidate snapshot unavailable');
  const manifest = candidateManifest(lib.material(link.snapshot));
  if (request.path === undefined)
    return {
      view: 'training',
      name: 'Candidate files',
      text: JSON.stringify({
        ...manifest,
        files: manifest.files.map(({ ref: _, ...file }) => file),
      }),
    };
  const file = manifest.files.find((f) => f.path === request.path);
  if (!file) throw new Error('Candidate file unavailable');
  return {
    name: file.path,
    view: 'training',
    text: candidateSource(lib.material(file.ref)),
  };
}

function dashboardWrite(reads: MemoryReads, raw: unknown): MemoryWrite {
  json(raw);
  const { op, library, ...item } = fields(raw);
  if (library !== undefined) nonempty(library, 'Library');
  if (op === 'create') {
    fields(item, ['topic', 'keywords', 'category', 'summary', 'first']);
    const observation = readFinding(item.first);
    if (observation.evidence)
      throw new Error('Do not add evidence in the editor.');
    return {
      ...readTopic({
        topic: item.topic,
        keywords: item.keywords,
        category: item.category,
        summary: item.summary,
      }),
      changes: [{ op: 'add_observation', observation }],
    };
  }
  const id = nonempty(item.id, 'Topic ID');
  const { before, after } = item;
  if (before === undefined && after === undefined)
    throw new Error('Choose a change to save.');
  let change: MemoryChange;
  switch (op) {
    case 'topic':
      fields(item, ['id', 'before', 'after']);
      reads.observe(id, { topic: readTopic(before) });
      change = { op: 'update_topic', set: readTopicPatch(after) };
      break;
    case 'finding': {
      fields(item, ['id', 'before', 'after']);
      if (before === undefined) {
        const observation = readFinding(after);
        if (observation.evidence)
          throw new Error('Do not add evidence in the editor.');
        reads.observe(id, {});
        change = { op: 'add_observation', observation };
        break;
      }
      const { id: original, ...content } = fields(before);
      const observationId = nonempty(original, 'Observation ID');
      const value = readFinding(content);
      reads.observe(id, { observations: [{ ...value, id: observationId }] });
      if (after === undefined) {
        change = { op: 'remove_observation', observationId };
        break;
      }
      const { evidence, ...patch } = fields(after);
      const keep =
        evidence === undefined
          ? (value.evidence ?? [])
          : stringList(evidence, 'Evidence');
      if (keep.some((ref) => !value.evidence?.includes(ref)))
        throw new Error(
          'Only existing evidence for this finding can be retained.',
        );
      change = {
        op: 'update_observation',
        observationId,
        set: readFindingPatch(patch),
        removeEvidence: value.evidence?.filter((ref) => !keep.includes(ref)),
      };
      break;
    }
    default:
      throw new Error('Unknown Memory operation.');
  }
  return { id, changes: [change] };
}

export function editLibrary(directory: string, raw: unknown): WriteReceipt {
  const reads = new MemoryReads();
  const write = dashboardWrite(reads, raw);
  const { library } = fields(raw);
  return writeExperience(
    new ExperienceLibrary(
      directory,
      library === undefined ? undefined : nonempty(library, 'Library'),
    ),
    reads,
    write,
  );
}
