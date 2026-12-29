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

import { type PluginTargets, pluginTargetsSchema } from './plugin-evolution.js';
import type { JsonObject } from './json.js';

export const runtimeEvolutionKinds = ['memory', 'reflection'] as const;
export type RuntimeEvolutionKind = (typeof runtimeEvolutionKinds)[number];
export type RuntimeEvolutionDeclaration = boolean | { configFile: string };
const stepTriggers = ['before-step', 'after-step'] as const;
export type RuntimeEvolutionTrigger = {
  on:
    | 'policy-completed'
    | 'session-completed'
    | 'loop'
    | (typeof stepTriggers)[number];
  every: number;
  step?: string;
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
    on?: 'policy-completed' | 'session-completed' | 'loop' | 'after-step';
    every?: number;
    step?: string;
  };
  budget?: { timeoutSeconds?: number; evidenceBytes?: number; tokens?: number };
  evidence?: EvidenceDeclaration & {
    maxMaterialBytes?: number;
    candidateSnapshots?: CandidateSnapshotMode;
  };
  targets?: { include?: string[]; exclude?: string[] };
};
export type ResourceSelection = Record<string, string[] | '*'>;
export type ReflectionParameterRules = Record<string, JsonObject>;

/** Scalar assertions only. Defaults and resource annotations belong to the plugin. */
export const reflectionParameterKeywords = [
  'type',
  'enum',
  'const',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'pattern',
];
export const reflectionParameterRulesSchema = {
  type: 'object',
  minProperties: 1,
  propertyNames: { pattern: '^/' },
  additionalProperties: {
    type: 'object',
    propertyNames: { enum: reflectionParameterKeywords },
    allOf: [{ $ref: 'http://json-schema.org/draft-07/schema#' }],
  },
};
type ParameterSelection = Record<string, ReflectionParameterRules>;
export type StrategyPermissions = {
  policy?: true;
  state?: true;
  triggers?: RuntimeEvolutionKind[];
};
export const strategyPermissionFields = {
  policy: { const: true },
  state: { const: true },
  triggers: {
    type: 'array',
    minItems: 1,
    uniqueItems: true,
    items: { enum: ['memory', 'reflection'] },
  },
};
export type ReflectionConfiguration = RuntimeEvolutionFile & {
  goal?: string;
  evidence?: EvidenceDeclaration & { window?: ReflectionEvidenceWindow };
  targets?: StrategyPermissions & {
    plugins?: PluginTargets;
    config?: '*' | Record<string, string[]>;
    include?: ResourceSelection;
    exclude?: ResourceSelection;
    parameters?: ParameterSelection;
  };
};

export const reflectionConfigPathsSchema = {
  type: 'array',
  minItems: 1,
  uniqueItems: true,
  items: { type: 'string', pattern: '^/' },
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
      enum: ['loop', 'session-completed', 'policy-completed', ...stepTriggers],
    },
    every: positive,
    step: name,
  },
  if: { required: ['on'], properties: { on: { enum: [...stepTriggers] } } },
  then: { required: ['step'] },
  else: { not: { required: ['step'] } },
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
  const resources: JsonObject = {
    type: 'object',
    additionalProperties: {
      oneOf: [
        { const: '*' },
        { const: ['*'] },
        {
          ...runtimeEvolutionNames,
          minItems: 1,
          items: { ...name, not: { const: '*' } },
        },
      ],
    },
  };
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
                  enum: [
                    'policy-completed',
                    'session-completed',
                    'loop',
                    'after-step',
                  ],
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
      targets: {
        type: 'object',
        additionalProperties: false,
        ...(kind === 'memory'
          ? {
              properties: {
                include: runtimeEvolutionNames,
                exclude: runtimeEvolutionNames,
              },
            }
          : {
              anyOf: [
                { required: ['include'] },
                { required: ['plugins'] },
                { required: ['parameters'] },
                { required: ['config'] },
                ...Object.keys(strategyPermissionFields).map((key) => ({
                  required: [key],
                })),
              ],
              properties: {
                ...strategyPermissionFields,
                plugins: pluginTargetsSchema,
                config: {
                  oneOf: [
                    { const: '*' },
                    {
                      type: 'object',
                      minProperties: 1,
                      additionalProperties: reflectionConfigPathsSchema,
                    },
                  ],
                },
                include: { ...resources, minProperties: 1 },
                exclude: resources,
                parameters: {
                  type: 'object',
                  minProperties: 1,
                  additionalProperties: reflectionParameterRulesSchema,
                },
              },
            }),
      },
    },
  };
}
