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
  type EvaluationProtocol,
  evaluationProtocolSchema,
} from './evaluation-protocol.js';
import type { JsonObject, JsonSchema } from './json.js';
import {
  runtimeEvolutionDeclarationSchema,
  type RuntimeEvolutionDeclaration,
} from './runtime-evolution.js';

/** Strategy trust covers loading, checking, testing and executing generated code. */
export const policyExecutionSchema: JsonObject = {
  type: 'object',
  additionalProperties: false,
  required: ['trust'],
  properties: { trust: { enum: ['strategy'] } },
};

export type StrategyDependencyPermission =
  | 'locked'
  | 'registry'
  | 'unrestricted';
export type StrategyPermissionsDeclaration = {
  dependencies?: StrategyDependencyPermission;
};
export const strategyPermissionsSchema: JsonObject = {
  type: 'object',
  additionalProperties: false,
  properties: {
    dependencies: { enum: ['locked', 'registry', 'unrestricted'] },
  },
};

/** A declaration may inherit its plugin and individual configuration fields. */
export interface BindingDeclaration {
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
  policyExecution?: { trust: 'strategy' };
  permissions?: StrategyPermissionsDeclaration;
  evaluationProtocol?: EvaluationProtocol;
  schemaVersion: 'rsi.recipe/v1';
  id: string;
  description?: string;
  application: { plugin: string; config?: JsonObject };
  policy: (
    | { path: string; include?: string[]; exclude?: string[]; id?: never }
    | { id: string; path?: never }
  ) & {
    config?: JsonObject;
    input?: JsonObject;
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

const deliveryPointer = { type: 'string', pattern: '^/(?:[^~]|~[01])+$' };

export const recipeDeclarationSchema: JsonSchema = {
  type: 'object',
  properties: {
    schemaVersion: { const: 'rsi.recipe/v1' },
    policyExecution: policyExecutionSchema,
    permissions: strategyPermissionsSchema,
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
        path: { type: 'string', minLength: 1 },
        include: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
          uniqueItems: true,
        },
        exclude: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
          uniqueItems: true,
        },
        id: { type: 'string', minLength: 1 },
        config: { type: 'object' },
        input: { type: 'object' },
      },
      oneOf: [{ required: ['path'] }, { required: ['id'] }],
      additionalProperties: false,
    },
    bindings: {
      type: 'object',
      additionalProperties: bindingDeclarationSchema,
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
