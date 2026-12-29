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
  Finding,
  Topic,
  Observation,
  FindingPatch,
  MemoryCandidateLink,
} from '../contracts/models/experience.js';
import type { JsonObject } from '../contracts/json.js';
export const memoryPageSize = 5;

export function fields(
  value: unknown,
  allowed?: readonly string[],
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected a Memory object.');
  if (allowed) {
    for (const key of Object.keys(value))
      if (!allowed.includes(key)) throw new Error('Unexpected field: ' + key);
  }
  return value as Record<string, unknown>;
}

export function nonempty(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0'))
    throw new Error(label + ' must contain text.');
  return value;
}

export function libraryName(value: unknown = 'default'): string {
  const name = nonempty(value, 'Memory library');
  if (
    /[/\\:*?"<>|\x00-\x1f]|[. ]$|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(
      name,
    ) ||
    name !== name.trim()
  )
    throw new Error(
      'Memory library must be a single directory name, not a path.',
    );
  return name;
}

export function stringList(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new Error(label + ' must be a list.');
  return value.map((item) => nonempty(item, label));
}

/** Use the same ASCII case folding for local writes, imports and Git merges. */
export function topicKey(topic: string): string {
  return topic.trim().replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

export function readTopicPatch(value: unknown): Partial<Topic> {
  const item = fields(value, ['topic', 'keywords', 'category', 'summary']);
  const result: Partial<Topic> = {};
  if (item.category !== undefined)
    result.category = nonempty(item.category, 'Category').trim();
  if (item.summary !== undefined)
    result.summary = nonempty(item.summary, 'Summary').trim();
  if (item.topic !== undefined)
    result.topic = nonempty(item.topic, 'Topic').trim();
  if (item.keywords !== undefined)
    result.keywords = [
      ...new Set(stringList(item.keywords, 'Alias').map((word) => word.trim())),
    ];
  if (!Object.keys(result).length)
    throw new Error('Specify a topic or keywords.');
  return result;
}
export function readTopic(value: unknown): Topic {
  const { topic, keywords, category, summary } = readTopicPatch(value);
  return {
    topic: nonempty(topic, 'Topic'),
    ...(category ? { category } : {}),
    ...(summary ? { summary } : {}),
    ...(keywords?.length ? { keywords } : {}),
  };
}

export function readFindingPatch(value: unknown): FindingPatch {
  const item = fields(value, ['finding', 'conditions', 'advice']);
  const result: FindingPatch = {};
  if (item.finding !== undefined)
    result.finding = nonempty(item.finding, 'Finding');
  if (item.conditions === null) result.conditions = null;
  else if (item.conditions !== undefined) {
    const conditions = fields(item.conditions);
    for (const key of Object.keys(conditions)) nonempty(key, 'Condition name');
    // The enclosing request is decoded as JSON and checked again at the mutation boundary.
    result.conditions = conditions as JsonObject;
  }
  if (item.advice !== undefined)
    result.advice =
      item.advice === null ? null : nonempty(item.advice, 'Advice');
  return result;
}
export function readFinding(value: unknown): Finding {
  const { evidence, ...raw } = fields(value);
  const { finding, conditions, advice } = readFindingPatch(raw);
  if (conditions === null || advice === null)
    throw new Error('Only a patch can clear fields with null.');
  const refs =
    evidence === undefined
      ? []
      : [...new Set(stringList(evidence, 'Evidence'))];
  return {
    finding: nonempty(finding, 'Finding'),
    ...(conditions && Object.keys(conditions).length ? { conditions } : {}),
    ...(advice ? { advice } : {}),
    ...(refs.length ? { evidence: refs } : {}),
  };
}

export function readObservation(value: unknown): Observation {
  const { id, updatedAt, ...finding } = fields(value);
  const date = nonempty(updatedAt, 'updatedAt');
  if (
    !Number.isFinite(Date.parse(date)) ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(date)
  )
    throw new Error('updatedAt must be an ISO 8601 UTC timestamp.');
  return {
    id: nonempty(id, 'Observation ID'),
    updatedAt: date,
    ...readFinding(finding),
  };
}

export function readFindings(value: unknown): Observation[] {
  if (!Array.isArray(value) || !value.length)
    throw new Error('A topic needs at least one finding.');
  return value.map(readObservation);
}

export function readCandidateLink(value: unknown): MemoryCandidateLink {
  const row = fields(value);
  const candidateId = nonempty(row.candidateId, 'Candidate ID');
  const { kind, snapshot } = row;
  if (
    !/^C[1-9]\d*$/.test(candidateId) ||
    (kind !== 'diff' && kind !== 'evaluation' && kind !== 'record') ||
    (snapshot !== undefined &&
      (typeof snapshot !== 'string' || !/^[a-f0-9]{64}$/.test(snapshot)))
  )
    throw new Error('Invalid Memory candidate link');
  return {
    candidateId,
    sourceId: nonempty(row.sourceId, 'Candidate origin'),
    experimentId: nonempty(row.experimentId, 'Experiment'),
    sessionId: nonempty(row.sessionId, 'Session'),
    evidenceId: nonempty(row.evidenceId, 'Evidence ID'),
    kind,
    ...(snapshot ? { snapshot } : {}),
  };
}

export function sameCandidate(
  a: MemoryCandidateLink,
  b: MemoryCandidateLink,
): boolean {
  return (
    a.candidateId === b.candidateId &&
    a.experimentId === b.experimentId &&
    a.sessionId === b.sessionId &&
    a.sourceId === b.sourceId
  );
}
