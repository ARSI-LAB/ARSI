import type { JsonObject } from './json.js';

export const runtimeEvolutionKinds = ['memory', 'reflection'] as const;
export type RuntimeEvolutionKind = (typeof runtimeEvolutionKinds)[number];
export type RuntimeEvolutionDeclaration = boolean | { configFile: string };
export type RuntimeEvolutionTrigger = {
  on: 'loop-iteration' | 'loop-end' | 'experiment-end' | 'after-step';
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
export type MemoryRecommendation = {
  agentRef?: string;
  limit?: number;
  timeoutSeconds?: number;
  maxToolCalls?: number;
};
export type MemoryConfiguration = Omit<
  RuntimeEvolutionFile,
  'trigger' | 'budget'
> & {
  library?: string;
  shared?: string;
  sharedBranch?: string;
  recommendation?: boolean | MemoryRecommendation;
  trigger?: { on?: 'loop' | 'after-step'; every?: number; step?: string };
  budget?: { timeoutSeconds?: number };
  evidence?: EvidenceDeclaration & { maxMaterialBytes?: number };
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
export type ReflectionConfiguration = RuntimeEvolutionFile & {
  goal?: string;
  evidence?: EvidenceDeclaration & { window?: ReflectionEvidenceWindow };
  targets: { exclude?: ResourceSelection } & (
    | { include: ResourceSelection; parameters?: ParameterSelection }
    | { include?: ResourceSelection; parameters: ParameterSelection }
  );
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
export const runtimeEvolutionTriggerSchema = {
  type: 'object',
  properties: {
    on: {
      enum: ['loop-iteration', 'loop-end', 'experiment-end', 'after-step'],
    },
    every: positive,
    step: name,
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
    ...(kind === 'reflection'
      ? { required: ['targets'] }
      : { dependencies: { sharedBranch: ['shared'] } }),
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
                on: { enum: ['loop', 'after-step'] },
              },
            },
            budget: {
              ...common.budget,
              properties: {
                timeoutSeconds: common.budget.properties.timeoutSeconds,
              },
            },
            recommendation: {
              oneOf: [
                { type: 'boolean' },
                {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    agentRef: name,
                    limit: positive,
                    maxToolCalls: positive,
                    timeoutSeconds: common.budget.properties.timeoutSeconds,
                  },
                },
              ],
            },
          }
        : { goal: name }),
      evidence: {
        type: 'object',
        additionalProperties: false,
        properties: {
          view: { enum: [...runtimeEvolutionEvidenceViews] },
          ...(kind === 'reflection'
            ? { window: { enum: [...runtimeEvolutionEvidenceWindows] } }
            : { maxMaterialBytes: positive }),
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
              anyOf: [{ required: ['include'] }, { required: ['parameters'] }],
              properties: {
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
