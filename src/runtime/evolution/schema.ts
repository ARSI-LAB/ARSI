import {
  type PluginTargets,
  pluginTargetsSchema,
} from '../../contracts/plugin-evolution.js';
import type { JsonObject, JsonValue } from '../../contracts/json.js';
import {
  runtimeEvolutionNames,
  type StrategyPermissions,
  strategyPermissionFields,
  reflectionParameterRulesSchema,
  reflectionConfigPathsSchema,
  type ReflectionParameterRules,
  runtimeEvolutionEvidenceViews,
  runtimeEvolutionEvidenceWindows,
  type ReflectionEvidenceWindow,
  type RuntimeEvolutionEvidenceView,
  runtimeEvolutionTriggerSchema,
  type RuntimeEvolutionKind,
  type RuntimeEvolutionTrigger,
} from '../../contracts/runtime-evolution.js';
import { validate } from '../../shared/schema.js';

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
  goal: string;
  goalFile: string;
  plugin: string;
  config: JsonObject;
  agentBinding?: { plugin: string; config: JsonObject };
  observe: RuntimeEvolutionObserve;
  trigger: RuntimeEvolutionTrigger;
  evidenceView: RuntimeEvolutionEvidenceView;
  budget: {
    elapsedWallMs?: number;
    evidenceBytes?: number;
  };
};
export type MemoryConfig = RuntimeEvolutionConfig & {
  consumers: string[];
  seed?: { directory: string };
  seedArtifactRef?: string;
};
export type ReflectionConfig = RuntimeEvolutionConfig & {
  authority?: 'default' | 'recipe';
  evidenceWindow?: ReflectionEvidenceWindow;
  strategy?: StrategyPermissions;
  plugins?: PluginTargets;
  targets: Record<
    string,
    {
      resources: string[];
      config?: string[];
      parameters?: ReflectionParameterRules;
    }
  >;
};
const text = { type: 'string', minLength: 1 };
const number = { type: 'integer', minimum: 1 };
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
      required: [
        'digest',
        'plugin',
        'goal',
        'goalFile',
        'config',
        'trigger',
        'observe',
        'evidenceView',
        'budget',
        kind === 'memory' ? 'consumers' : 'targets',
      ],
      properties: {
        digest: text,
        plugin: text,
        goal: text,
        goalFile: text,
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
          },
        },
        ...(kind === 'memory'
          ? {
              consumers: runtimeEvolutionNames,
              seed: {
                type: 'object',
                properties: { directory: text },
                required: ['directory'],
                additionalProperties: false,
              },
              seedArtifactRef: text,
            }
          : {
              plugins: pluginTargetsSchema,
              authority: { enum: ['default', 'recipe'] },
              strategy: {
                type: 'object',
                minProperties: 1,
                properties: strategyPermissionFields,
                additionalProperties: false,
              },
              evidenceWindow: { enum: [...runtimeEvolutionEvidenceWindows] },
              targets: {
                type: 'object',
                additionalProperties: {
                  type: 'object',
                  properties: {
                    resources: runtimeEvolutionNames,
                    config: reflectionConfigPathsSchema,
                    parameters: reflectionParameterRulesSchema,
                  },
                  required: ['resources'],
                  additionalProperties: false,
                },
              },
            }),
      },
    },
    raw,
    'locked ' + kind,
  );
  return raw as MemoryConfig | ReflectionConfig;
}

export function grantedFields(
  config: ReflectionConfig,
  name: string,
): string[] {
  const target = config.targets[name];
  return target
    ? [
        ...(target.config ?? []),
        ...Object.keys(target.parameters ?? {}),
        ...target.resources,
      ]
    : [];
}
