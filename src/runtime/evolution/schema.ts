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

import type { JsonObject, JsonValue } from '../../contracts/json.js';
import type { JsonSchema } from '../../contracts/index.js';
import {
  candidateSnapshotModes,
  type CandidateSnapshotMode,
  runtimeEvolutionNames,
  memoryWritersSchema,
  type MemoryWriters,
  componentLimitsSchema,
  runtimeEvolutionEvidenceViews,
  runtimeEvolutionEvidenceWindows,
  type ReflectionEvidenceWindow,
  type RuntimeEvolutionEvidenceView,
  runtimeEvolutionTriggerSchema,
  type RuntimeEvolutionKind,
  type RuntimeEvolutionTrigger,
} from '../../contracts/runtime-evolution.js';
import { validate } from '../../shared/schema.js';
import { checkSharedBranch } from '../storage/memory-git.js';

export type RuntimeEvolutionObserve = {
  bindings?: string[];
  excludeBindings?: string[];
  steps?: string[];
  excludeSteps?: string[];
  includeBaseline?: boolean;
  includeCandidateDiffs?: boolean;
};
type RuntimeEvolutionConfig = {
  digest: string;
  plugin: string;
  config: JsonObject;
  agentBinding?: { plugin: string; config: JsonObject };
  observe: RuntimeEvolutionObserve;
  trigger: RuntimeEvolutionTrigger;
  evidenceView: RuntimeEvolutionEvidenceView;
  budget: {
    elapsedWallMs?: number;
    evidenceBytes?: number;
    tokens?: number;
  };
};
export type MemoryConfig = RuntimeEvolutionConfig & {
  consumers: string[];
  library: string;
  shared?: string;
  sharedBranch?: string;
  maxMaterialBytes: number;
  candidateSnapshots?: CandidateSnapshotMode;
  writers?: MemoryWriters;
  history?: string[];
  categories?: string[];
  dreaming?: boolean;
  policy?: JsonObject;
};
export type ReflectionConfig = RuntimeEvolutionConfig & {
  permissions?: import('./strategy-revisions.js').StrategyLimits;
  goal: string;
  goalFile: string;
  policyGuide?: string;
  evidenceWindow?: ReflectionEvidenceWindow;
};
const text = { type: 'string', minLength: 1 };
const number = { type: 'integer', minimum: 1 };

/** File resources owned by a module outside its plugin configuration. */
export const evolutionResourceSchemas: Partial<
  Record<RuntimeEvolutionKind, JsonSchema>
> = {
  reflection: {
    type: 'object',
    properties: { goalFile: { type: 'string', 'x-rsi-path': 'file' } },
  },
};

export function lockedEvolution(definition: JsonObject): {
  lockedEvolution: true;
  memory?: MemoryConfig;
  reflection?: ReflectionConfig;
} {
  return {
    lockedEvolution: true,
    ...(definition.memory
      ? { memory: parseLockedConfig('memory', definition.memory) }
      : {}),
    ...(definition.reflection
      ? { reflection: parseLockedConfig('reflection', definition.reflection) }
      : {}),
  };
}

export function parseLockedConfig(kind: 'memory', raw: JsonValue): MemoryConfig;
export function parseLockedConfig(
  kind: 'reflection',
  raw: JsonValue,
): ReflectionConfig;
export function parseLockedConfig(
  kind: RuntimeEvolutionKind,
  raw: JsonValue,
): MemoryConfig | ReflectionConfig {
  validate(
    {
      type: 'object',
      additionalProperties: false,
      ...(kind === 'memory'
        ? { dependencies: { sharedBranch: ['shared'] } }
        : {}),
      required: [
        'digest',
        'plugin',
        'config',
        'trigger',
        'observe',
        'evidenceView',
        'budget',
        ...(kind === 'memory'
          ? ['consumers', 'library', 'maxMaterialBytes']
          : ['goal', 'goalFile']),
      ],
      properties: {
        digest: text,
        plugin: text,
        config: { type: 'object' },
        agentBinding: {
          type: 'object',
          properties: {
            plugin: { const: 'agent.pi' },
            config: { type: 'object' },
          },
          required: ['plugin', 'config'],
          additionalProperties: false,
        },
        trigger: {
          ...runtimeEvolutionTriggerSchema,
          required: ['on', 'every'],
        },
        observe: {
          type: 'object',
          additionalProperties: false,
          properties: {
            bindings: runtimeEvolutionNames,
            excludeBindings: runtimeEvolutionNames,
            steps: runtimeEvolutionNames,
            excludeSteps: runtimeEvolutionNames,
            includeCandidateDiffs: { type: 'boolean' },
            includeBaseline: { type: 'boolean' },
          },
        },
        evidenceView: { enum: [...runtimeEvolutionEvidenceViews] },
        budget: {
          type: 'object',
          additionalProperties: false,
          properties: {
            elapsedWallMs: number,
            evidenceBytes: number,
            ...(kind === 'memory' ? { tokens: number } : {}),
          },
        },
        ...(kind === 'memory'
          ? {
              consumers: runtimeEvolutionNames,
              library: text,
              shared: text,
              sharedBranch: text,
              maxMaterialBytes: number,
              candidateSnapshots: { enum: [...candidateSnapshotModes] },
              policy: { type: 'object' },
              writers: memoryWritersSchema,
              history: runtimeEvolutionNames,
              categories: runtimeEvolutionNames,
              dreaming: { type: 'boolean' },
            }
          : {
              permissions: componentLimitsSchema,
              goal: text,
              goalFile: text,
              policyGuide: text,
              evidenceWindow: { enum: [...runtimeEvolutionEvidenceWindows] },
            }),
      },
    },
    raw,
    'locked ' + kind,
  );
  const trigger = (raw as MemoryConfig | ReflectionConfig).trigger;
  if (
    trigger.on === 'policy-completed' &&
    (kind !== 'memory' || trigger.every !== 1)
  )
    throw new Error('Invalid locked policy-completed trigger');
  if (kind === 'memory' && trigger.on === 'coordination')
    throw new Error('Invalid locked Memory trigger');
  if (kind === 'memory') {
    const memory = raw as MemoryConfig;
    checkCandidateSnapshots(memory.candidateSnapshots, memory.evidenceView);
    if (memory.sharedBranch !== undefined)
      checkSharedBranch(memory.sharedBranch);
    return memory;
  }
  return raw as ReflectionConfig;
}

export function checkCandidateSnapshots(
  mode: CandidateSnapshotMode | undefined,
  view: RuntimeEvolutionEvidenceView,
): void {
  if (mode && view !== 'training')
    throw new Error(
      'memory.evidence.candidateSnapshots requires the training evidence view',
    );
}
