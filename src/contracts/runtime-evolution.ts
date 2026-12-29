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

import type { JsonObject } from './json.js';

export const runtimeEvolutionKinds = ['memory', 'reflection'] as const;
export type RuntimeEvolutionKind = (typeof runtimeEvolutionKinds)[number];
export type RuntimeEvolutionDeclaration = boolean | { configFile: string };
export type RuntimeEvolutionTrigger = {
  on: 'policy-completed' | 'coordination' | 'session-completed';
  every: number;
};
export type RuntimeEvolutionBudget = {
  timeoutSeconds?: number;
  evidenceBytes?: number;
};

export const runtimeEvolutionEvidenceViews = [
  'execution',
  'training',
  'training-summary',
] as const;
export type RuntimeEvolutionEvidenceView =
  (typeof runtimeEvolutionEvidenceViews)[number];

export const runtimeEvolutionEvidenceWindows = [
  'incremental',
  'cumulative',
] as const;
export type ReflectionEvidenceWindow =
  (typeof runtimeEvolutionEvidenceWindows)[number];

export type EvidenceDeclaration = {
  view?: RuntimeEvolutionEvidenceView;
  includeBindings?: string[];
  excludeBindings?: string[];
  includeSteps?: string[];
  excludeSteps?: string[];
};
type RuntimeEvolutionFile = {
  trigger?: Partial<RuntimeEvolutionTrigger>;
  evidence?: EvidenceDeclaration;
  implementation?: { contract?: string; ref?: string; config?: JsonObject };
  budget?: RuntimeEvolutionBudget;
};
export type MemoryWriters = {
  bindings?: string[];
  reflection?: boolean;
  watchdog?: boolean;
};
export const candidateSnapshotModes = ['changed', 'full'] as const;
export type CandidateSnapshotMode = (typeof candidateSnapshotModes)[number];

export type MemoryConfiguration = Omit<
  RuntimeEvolutionFile,
  'trigger' | 'budget'
> & {
  library?: string;
  shared?: string;
  sharedBranch?: string;
  session?: { writers?: MemoryWriters };
  history?: string[];
  categories?: string[];
  dreaming?: boolean;
  trigger?: {
    on?: 'policy-completed' | 'session-completed';
    every?: number;
  };
  budget?: { timeoutSeconds?: number; evidenceBytes?: number; tokens?: number };
  evidence?: EvidenceDeclaration & {
    maxMaterialBytes?: number;
    candidateSnapshots?: CandidateSnapshotMode;
  };
  targets?: { include?: string[]; exclude?: string[] };
};
export const componentLimitsSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    policy: { type: 'boolean' },
    plugins: {
      type: 'object',
      additionalProperties: false,
      properties: {
        create: { type: 'boolean' },
        exclude: {
          type: 'array',
          uniqueItems: true,
          items: { type: 'string', minLength: 1 },
        },
      },
    },
  },
};
export type ReflectionConfiguration = RuntimeEvolutionFile & {
  permissions?: {
    policy?: boolean;
    plugins?: { create?: boolean; exclude?: string[] };
  };
  goal?: string;
  evidence?: EvidenceDeclaration & { window?: ReflectionEvidenceWindow };
};
const name = { type: 'string', minLength: 1, pattern: '\\S' };
export const runtimeEvolutionNames = {
  type: 'array',
  uniqueItems: true,
  items: name,
};
const positive = {
  type: 'integer',
  minimum: 1,
  maximum: Number.MAX_SAFE_INTEGER,
};
export const memoryWritersSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    bindings: runtimeEvolutionNames,
    reflection: { type: 'boolean' },
    watchdog: { type: 'boolean' },
  },
};
export const runtimeEvolutionTriggerSchema = {
  type: 'object',
  properties: {
    on: {
      enum: ['coordination', 'session-completed', 'policy-completed'],
    },
    every: positive,
  },
  additionalProperties: false,
};
export const runtimeEvolutionDeclarationSchema: JsonObject = {
  oneOf: [
    { type: 'boolean' },
    {
      type: 'object',
      properties: { configFile: name },
      required: ['configFile'],
      additionalProperties: false,
    },
  ],
};
const common = {
  trigger: runtimeEvolutionTriggerSchema,
  budget: {
    type: 'object',
    properties: {
      timeoutSeconds: { ...positive, maximum: Math.floor(2147483647 / 1000) },
      evidenceBytes: positive,
    },
    additionalProperties: false,
  },
};
export function runtimeEvolutionFileSchema(
  kind: RuntimeEvolutionKind,
): JsonObject {
  return {
    type: 'object',
    additionalProperties: false,
    ...(kind === 'memory'
      ? { dependencies: { sharedBranch: ['shared'] } }
      : {}),
    properties: {
      ...common,
      ...(kind === 'memory'
        ? {
            library: name,
            shared: name,
            sharedBranch: name,
            trigger: {
              ...runtimeEvolutionTriggerSchema,
              properties: {
                ...runtimeEvolutionTriggerSchema.properties,
                on: {
                  enum: ['policy-completed', 'session-completed'],
                },
              },
            },
            budget: {
              ...common.budget,
              properties: { ...common.budget.properties, tokens: positive },
            },
            session: {
              type: 'object',
              additionalProperties: false,
              properties: { writers: memoryWritersSchema },
            },
            dreaming: { type: 'boolean' },
            history: runtimeEvolutionNames,
            categories: runtimeEvolutionNames,
          }
        : { goal: name }),
      evidence: {
        type: 'object',
        additionalProperties: false,
        properties: {
          view: { enum: [...runtimeEvolutionEvidenceViews] },
          ...(kind === 'reflection'
            ? { window: { enum: [...runtimeEvolutionEvidenceWindows] } }
            : {
                maxMaterialBytes: positive,
                candidateSnapshots: { enum: [...candidateSnapshotModes] },
              }),
          includeBindings: runtimeEvolutionNames,
          excludeBindings: runtimeEvolutionNames,
          includeSteps: runtimeEvolutionNames,
          excludeSteps: runtimeEvolutionNames,
        },
      },
      implementation: {
        type: 'object',
        properties: {
          contract: { const: 'contract.' + kind },
          ref: name,
          config: { type: 'object' },
        },
        additionalProperties: false,
      },
      ...(kind === 'reflection'
        ? { permissions: componentLimitsSchema }
        : {
            targets: {
              type: 'object',
              additionalProperties: false,
              properties: {
                include: runtimeEvolutionNames,
                exclude: runtimeEvolutionNames,
              },
            },
          }),
    },
  };
}
