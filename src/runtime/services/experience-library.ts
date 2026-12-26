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
import { ExperienceLibrary } from '../storage/experience-library.js';
import {
  MemoryReads,
  writeExperience,
  type WriteReceipt,
} from './experience-graph.js';

export { browseLibrary } from '../storage/experience-library.js';

/** Local dashboards can follow only evidence currently reachable from this library. */
export function libraryMaterial(
  directory: string,
  library: string | undefined,
  ref: string,
): MemoryMaterial {
  const lib = new ExperienceLibrary(directory, library);
  if (
    !lib.read((db) =>
      db
        .prepare(
          `SELECT 1 FROM experiences, json_each(observations) AS obs,
      json_each(obs.value,'$.evidence') AS evidence WHERE evidence.value=? LIMIT 1`,
        )
        .get(ref),
    )
  )
    throw new Error(
      'Material is absent or no longer referenced in this library.',
    );
  return lib.material(ref);
}

function dashboardWrite(reads: MemoryReads, raw: unknown): MemoryWrite {
  json(raw);
  const { op, library, ...item } = fields(raw);
  if (library !== undefined) nonempty(library, 'Library');
  if (op === 'create') {
    fields(item, ['topic', 'keywords', 'first']);
    const observation = readFinding(item.first);
    if (observation.evidence)
      throw new Error('Do not add evidence in the editor.');
    return {
      ...readTopic({ topic: item.topic, keywords: item.keywords }),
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
    case 'link': {
      fields(item, ['id', 'to', 'newTo', 'before', 'after']);
      const to = nonempty(item.to, 'Link target');
      reads.observe(id, {
        relations:
          before === undefined
            ? []
            : [{ to, reason: nonempty(before, 'Original reason') }],
      });
      if (item.newTo !== undefined) {
        if (before === undefined || after === undefined)
          throw new Error(
            'Retarget an existing link with its original and new reason.',
          );
        const newTo = nonempty(item.newTo, 'New link target');
        if (newTo === to) throw new Error('Choose a different target.');
        return {
          id,
          changes: [
            { op: 'remove_relation', to },
            {
              op: 'upsert_relation',
              to: newTo,
              reason: nonempty(after, 'Reason').trim(),
            },
          ],
        };
      }
      change =
        after === undefined
          ? { op: 'remove_relation', to }
          : {
              op: 'upsert_relation',
              to,
              reason: nonempty(after, 'Reason').trim(),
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
