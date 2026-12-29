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

import {
  type EvolutionScope,
  type PluginRuntime,
  evolutionScopeSchema,
  pluginRuntimeSchema,
} from './plugin-evolution.js';
import {
  type EvaluationProtocol,
  evaluationProtocolSchema,
} from './evaluation-protocol.js';
import { object, string } from '../shared/json.js';
import type { JsonObject, JsonSchema, JsonValue } from './json.js';
import {
  runtimeEvolutionDeclarationSchema,
  type RuntimeEvolutionDeclaration,
} from './runtime-evolution.js';

/** TS runs in the Runtime process. This opt-in covers online revisions too. */
export const policyExecutionSchema: JsonObject = {
  type: 'object',
  additionalProperties: false,
  required: ['trust'],
  properties: { trust: { const: 'cooperative' } },
};

/** A declaration may inherit its plugin and individual configuration fields. */
export interface BindingDeclaration {
  package?: string;
  plugin?: string;
  config?: JsonObject;
}

/** The serializable form of one complete plugin binding. */
export interface Binding {
  plugin: string;
  config: JsonObject;
}

export type WatchdogConfig = JsonObject & {
  mode: 'basic' | 'repair' | 'dangerous';
  agentRef?: string;
  promptFile?: string;
  /** Overrides the selected Agent's execution deadline for each diagnosis. */
  timeoutMs?: number;
};

export const defaultWatchdogConfig: WatchdogConfig = Object.freeze({
  mode: 'basic',
});

export const watchdogConfigSchema: JsonSchema = {
  type: 'object',
  properties: {
    mode: { enum: ['basic', 'repair', 'dangerous'] },
    agentRef: { type: 'string', minLength: 1 },
    promptFile: { type: 'string', minLength: 1 },
    timeoutMs: { type: 'integer', minimum: 1, maximum: 2147483647 },
  },
  required: ['mode'],
  additionalProperties: false,
};

export interface RecipeDeclaration {
  policyExecution?: { trust: 'cooperative' };
  evolutionScope?: EvolutionScope;
  pluginRuntime?: PluginRuntime;
  evaluationProtocol?: EvaluationProtocol;
  schemaVersion: 'rsi.recipe/v1';
  id: string;
  description?: string;
  application: { plugin: string; config?: JsonObject };
  policy: (
    | { id: string; revision?: string; package?: never; file?: never }
    | { file: string; id?: never; package?: never; revision?: never }
    | { package: string; id?: string; revision?: never; file?: never }
  ) & {
    config?: JsonObject;
    input?: JsonObject;
    overrides?: { bindings: Record<string, { config: JsonObject }> };
  };
  bindings?: Record<string, BindingDeclaration>;
  budget?: Record<string, number>;
  /** JSON pointers into the final output. The optional baseline must measure the initial candidate on the same workload. */
  delivery?: {
    candidateRef: string;
    measurementRef: string;
    baselineMeasurementRef?: string;
  };
  watchdog?: WatchdogConfig | false;
  memory?: RuntimeEvolutionDeclaration;
  reflection?: RuntimeEvolutionDeclaration;
}

/** A normalized declaration, without runtime instances or executable definitions. */
export interface Recipe extends RecipeDeclaration {
  application: Binding;
  policy: { id: string; config: JsonObject; input: JsonObject };
  bindings: Record<string, Binding>;
  budget: Record<string, number>;
}

export const bindingDeclarationSchema = {
  type: 'object',
  properties: {
    plugin: { type: 'string', minLength: 1 },
    config: { type: 'object' },
  },
  additionalProperties: false,
};

// Decode the same declaration at load time and when reading saved Recipes.
export function recipeDelivery(
  recipe: JsonValue | undefined,
): RecipeDeclaration['delivery'] {
  if (
    !recipe ||
    typeof recipe !== 'object' ||
    Array.isArray(recipe) ||
    recipe.delivery === undefined
  )
    return;
  const delivery = object(recipe.delivery, 'recipe.delivery');
  return {
    candidateRef: string(delivery.candidateRef),
    measurementRef: string(delivery.measurementRef),
    ...(delivery.baselineMeasurementRef !== undefined && {
      baselineMeasurementRef: string(delivery.baselineMeasurementRef),
    }),
  };
}

const deliveryPointer = { type: 'string', pattern: '^/(?:[^~]|~[01])+$' };

export const recipeDeclarationSchema: JsonSchema = {
  type: 'object',
  properties: {
    schemaVersion: { const: 'rsi.recipe/v1' },
    policyExecution: policyExecutionSchema,
    evolutionScope: evolutionScopeSchema,
    pluginRuntime: pluginRuntimeSchema,
    evaluationProtocol: evaluationProtocolSchema,
    id: { type: 'string', minLength: 1 },
    description: { type: 'string' },
    application: {
      ...bindingDeclarationSchema,
      required: ['plugin'],
    },
    policy: {
      type: 'object',
      properties: {
        file: { type: 'string', minLength: 1 },
        id: { type: 'string', minLength: 1 },
        config: { type: 'object' },
        input: { type: 'object' },
        revision: { type: 'string', pattern: '^revision-[0-9a-f]{64}$' },
        package: { type: 'string', minLength: 1 },
        overrides: {
          type: 'object',
          required: ['bindings'],
          properties: {
            bindings: {
              type: 'object',
              additionalProperties: {
                type: 'object',
                required: ['config'],
                properties: { config: { type: 'object' } },
                additionalProperties: false,
              },
            },
          },
          additionalProperties: false,
        },
      },
      anyOf: [
        { required: ['file'] },
        { required: ['id'] },
        { required: ['package'] },
      ],
      additionalProperties: false,
    },
    bindings: {
      type: 'object',
      additionalProperties: {
        ...bindingDeclarationSchema,
        not: { required: ['plugin', 'package'] },
        properties: {
          ...bindingDeclarationSchema.properties,
          package: { type: 'string', minLength: 1 },
        },
      },
    },
    budget: {
      type: 'object',
      additionalProperties: { type: 'number', minimum: 0 },
    },
    delivery: {
      type: 'object',
      properties: {
        candidateRef: deliveryPointer,
        measurementRef: deliveryPointer,
        baselineMeasurementRef: deliveryPointer,
      },
      required: ['candidateRef', 'measurementRef'],
      additionalProperties: false,
    },
    watchdog: {
      anyOf: [{ const: false }, watchdogConfigSchema],
      default: defaultWatchdogConfig,
    },
    memory: runtimeEvolutionDeclarationSchema,
    reflection: runtimeEvolutionDeclarationSchema,
  },
  required: ['schemaVersion', 'id', 'application', 'policy'],
  additionalProperties: false,
};
