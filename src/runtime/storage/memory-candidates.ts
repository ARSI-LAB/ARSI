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
  MemoryCandidateLink,
  MemoryMaterial,
} from '../../contracts/models/experience.js';
import { validateFileTreePath } from '../../contracts/models/file-tree.js';
import {
  fields,
  nonempty,
  readCandidateLink,
} from '../../shared/experience.js';

export type CandidateFile = { path: string; ref: string; redacted?: boolean };
export type CandidateManifest = {
  mode: 'changed' | 'full';
  files: CandidateFile[];
  omitted: number;
};

// Older bundles carry the Session labels in structured receipts. They can
// identify a diff or an evaluation but never grant access to a snapshot.
function receiptLinks(material: MemoryMaterial): unknown[] {
  const { name, text, source } = material;
  if (
    !source?.sessionId ||
    !source.experimentId ||
    !Array.isArray(source.candidates)
  )
    return [];
  const label = name.slice(String(source.sessionId).length + 1);
  if (!/^(?:[PC]\d+ diff|E\d+ detail)$/.test(label)) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return [];
  }
  if (label.endsWith(' diff') && Array.isArray(raw)) {
    return raw.flatMap((row: unknown) => {
      if (
        !row ||
        typeof row !== 'object' ||
        !('id' in row) ||
        typeof row.id !== 'string' ||
        !/^C[1-9]\d*$/.test(row.id) ||
        !('diff' in row)
      )
        return [];
      return [{ candidateId: row.id, kind: 'diff' }];
    });
  }
  if (
    !raw ||
    typeof raw !== 'object' ||
    !('links' in raw) ||
    !Array.isArray(raw.links)
  )
    return [];
  const linked = source.linked;
  if (!Array.isArray(linked) || linked.length !== raw.links.length) return [];
  return raw.links.flatMap((candidateId: unknown, i: number) => {
    const ref = linked[i];
    if (
      typeof candidateId !== 'string' ||
      !/^C[1-9]\d*$/.test(candidateId) ||
      !ref ||
      typeof ref !== 'object' ||
      Array.isArray(ref) ||
      ref.type !== 'candidate'
    )
      return [];
    return [{ candidateId, kind: 'evaluation' }];
  });
}

export function candidateLinks(
  material: MemoryMaterial,
  evidenceId: string,
): MemoryCandidateLink[] {
  const { source, view } = material;
  if (!source || view !== 'training') return [];
  const entries = source.candidateLinks ?? receiptLinks(material);
  if (!Array.isArray(entries))
    throw new Error('Invalid Memory candidate links');
  const seen = new Set<string>();
  return entries.flatMap((item) => {
    const { candidateRef, ...value } = fields(item, [
      'candidateId',
      'kind',
      'snapshot',
      'candidateRef',
    ]);
    if (
      source.candidateLinks !== undefined &&
      (typeof candidateRef !== 'string' ||
        !Array.isArray(source.candidates) ||
        !source.candidates.some(
          (candidate) =>
            candidate &&
            typeof candidate === 'object' &&
            !Array.isArray(candidate) &&
            candidate.candidateRef === candidateRef,
        ))
    )
      throw new Error('Candidate is absent from the cited source');
    const link = readCandidateLink({
      ...value,
      sourceId: candidateRef ?? source.snapshot ?? evidenceId,
      experimentId: source.experimentId,
      sessionId: source.sessionId,
      evidenceId,
    });
    if (seen.has(link.candidateId)) {
      if (source.candidateLinks === undefined) return [];
      throw new Error('Duplicate Memory candidate link');
    }
    seen.add(link.candidateId);
    return link;
  });
}

export function candidateManifest(material: MemoryMaterial): CandidateManifest {
  if (
    material.view !== 'training' ||
    material.source ||
    material.name !== 'Candidate snapshot'
  )
    throw new Error('Invalid candidate snapshot material');
  const { mode, files, omitted } = fields(JSON.parse(material.text), [
    'mode',
    'files',
    'omitted',
  ]);
  if (
    (mode !== 'changed' && mode !== 'full') ||
    !Array.isArray(files) ||
    typeof omitted !== 'number' ||
    !Number.isSafeInteger(omitted) ||
    omitted < 0
  )
    throw new Error('Invalid candidate snapshot');
  const seen = new Set<string>();
  return {
    mode,
    omitted,
    files: files.map((raw: unknown) => {
      const file = fields(raw, ['path', 'ref', 'redacted']);
      const path = nonempty(file.path, 'Candidate file');
      validateFileTreePath(path, seen);
      if (
        typeof file.ref !== 'string' ||
        !/^[a-f0-9]{64}$/.test(file.ref) ||
        (file.redacted !== undefined && file.redacted !== true)
      )
        throw new Error('Invalid candidate file reference');
      return {
        path,
        ref: file.ref,
        ...(file.redacted ? { redacted: true } : {}),
      };
    }),
  };
}

export function candidateSource(material: MemoryMaterial): string {
  if (
    material.view !== 'training' ||
    material.source ||
    material.name !== 'Candidate source'
  )
    throw new Error('Invalid candidate file material');
  return material.text;
}

/** Only traverse the two authorized levels. Never follow arbitrary source metadata. */
export function reachableMaterials(
  roots: Set<string>,
  get: (ref: string) => MemoryMaterial,
): Record<string, MemoryMaterial> {
  const result: Record<string, MemoryMaterial> = {};
  const snapshots = new Set<string>();
  const fetch = (ref: string) =>
    Object.hasOwn(result, ref) ? result[ref]! : (result[ref] = get(ref));
  for (const ref of roots) {
    const material = fetch(ref);
    if (material.source?.candidateLinks === undefined) continue;
    for (const { snapshot } of candidateLinks(material, ref))
      if (snapshot) snapshots.add(snapshot);
  }
  for (const ref of snapshots)
    for (const file of candidateManifest(fetch(ref)).files)
      candidateSource(fetch(file.ref));
  return result;
}
