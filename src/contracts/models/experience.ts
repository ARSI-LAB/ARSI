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

import type { JsonObject } from '../json.js';
import type { RuntimeEvolutionEvidenceView } from '../runtime-evolution.js';

export interface Finding {
  finding: string;
  conditions?: JsonObject;
  advice?: string;
  evidence?: string[];
}
export interface Observation extends Finding {
  id: string;
  updatedAt: string;
}
export interface Topic {
  topic: string;
  keywords?: string[];
}
export interface Relation {
  to: string;
  reason: string;
}
export interface Experience extends Topic {
  id: string;
  observations: Observation[];
  relations: Relation[];
}
export interface TopicLink extends Relation {
  topic: string;
}
export interface ExperienceDetail extends Experience {
  relations: TopicLink[];
  incoming: { sourceId: string; topic: string; reason: string }[];
  materialNames: Record<string, string>;
}
export interface MemoryMaterial {
  name: string;
  view: RuntimeEvolutionEvidenceView;
  text: string;
}
export interface MemoryQuery {
  library?: string;
  q?: string;
  selected?: string;
  offset?: number;
}
export interface MemoryHit {
  id: string;
  topic: string;
  summary: string;
}
export interface MemoryPage {
  library: string;
  libraries: string[];
  writable: boolean;
  total: number;
  findings: number;
  matches: number;
  nextOffset: number | null;
  items: (MemoryHit & { count: number })[];
  matchedIds: string[];
  detail: ExperienceDetail | null;
}
export type FindingPatch = {
  finding?: string;
  conditions?: JsonObject | null;
  advice?: string | null;
};
export type MemoryChange =
  | { op: 'update_topic'; set: Partial<Topic> }
  | { op: 'add_observation'; observation: Finding }
  | {
      op: 'update_observation';
      observationId: string;
      set?: FindingPatch;
      addEvidence?: string[];
      removeEvidence?: string[];
    }
  | { op: 'remove_observation'; observationId: string }
  | { op: 'move_observation'; fromId: string; observationId: string }
  | { op: 'merge_experience'; fromId: string }
  | { op: 'upsert_relation'; to: string; reason: string }
  | { op: 'remove_relation'; to: string };
export type MemoryWrite = {
  id?: string;
  topic?: string;
  keywords?: string[];
  changes: MemoryChange[];
};
/** Dashboard mutations carry only the edited object's original value and changed fields. */
export type MemoryEdit = { library: string } & (
  | { op: 'create'; topic: string; keywords?: string[]; first: Finding }
  | { op: 'topic'; id: string; before: Topic; after: Partial<Topic> }
  | {
      op: 'finding';
      id: string;
      before?: Omit<Observation, 'updatedAt'>;
      after?: FindingPatch & { evidence?: string[] };
    }
  | {
      op: 'link';
      id: string;
      to: string;
      newTo?: string;
      before?: string;
      after?: string;
    }
);
