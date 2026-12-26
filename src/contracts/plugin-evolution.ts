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

export const pluginServices = [
  'invokeAgent',
  'readCandidate',
  'readEvidence',
  'readMeasurement',
  'applicationMetadata',
  'proposeCandidate',
  'recordMeasurement',
  'withInstance',
  'invoke',
] as const;
export type PluginService = (typeof pluginServices)[number];
export type PluginCapabilities = {
  services: PluginService[];
  bindings?: Record<string, string>;
};
export type PluginGrant = {
  services: PluginService[];
  invoke: string[];
  evidence?: 'training-summary' | 'training' | 'execution';
  maxInFlight?: number;
};
export type EditModes = Record<string, ('modify' | 'replace')[]>;
export type PluginTargets = { create?: boolean; bindings?: EditModes };
export type EvolutionScope = {
  plugins: {
    create?: { contracts?: string[]; allowNewContracts?: boolean };
    bindings?: EditModes;
    immutable?: { bindings?: string[]; implementations?: string[] };
  };
};
export type IsolationRequest = {
  trust: 'cooperative' | 'untrusted';
  minimumIsolation: string[];
};
export type PluginRuntime = {
  execution: IsolationRequest;
  maxAddedBindings: number;
  workerTimeoutSeconds: number;
  maxRepairAttempts?: number;
  added?: PluginGrant;
  bindings?: Record<string, PluginGrant>;
  npm?: Record<string, string>;
  sourceDirectories?: string[];
};
const name = { type: 'string', minLength: 1 };
const names = { type: 'array', uniqueItems: true, items: name };
const count = { type: 'integer', minimum: 0, maximum: 2147483647 };
const named = {
  type: 'object',
  propertyNames: {
    type: 'string',
    pattern: '^[a-zA-Z][a-zA-Z0-9_.-]*$',
    not: { enum: ['constructor', 'prototype'] },
  },
};
const modes = {
  ...named,
  additionalProperties: {
    type: 'array',
    minItems: 1,
    uniqueItems: true,
    items: { enum: ['modify', 'replace'] },
  },
};
export const pluginTargetsSchema: JsonObject = {
  type: 'object',
  additionalProperties: false,
  properties: { create: { type: 'boolean' }, bindings: modes },
};
export const evolutionScopeSchema: JsonObject = {
  type: 'object',
  additionalProperties: false,
  required: ['plugins'],
  properties: {
    plugins: {
      type: 'object',
      additionalProperties: false,
      properties: {
        create: {
          type: 'object',
          additionalProperties: false,
          properties: {
            contracts: names,
            allowNewContracts: { type: 'boolean' },
          },
        },
        bindings: modes,
        immutable: {
          type: 'object',
          additionalProperties: false,
          properties: { bindings: names, implementations: names },
        },
      },
    },
  },
};
const grant = {
  type: 'object',
  additionalProperties: false,
  required: ['services', 'invoke'],
  properties: {
    services: { ...names, items: { enum: [...pluginServices] } },
    invoke: names,
    evidence: { enum: ['training-summary', 'training', 'execution'] },
    maxInFlight: { ...count, minimum: 1 },
  },
};
export const pluginRuntimeSchema: JsonObject = {
  type: 'object',
  additionalProperties: false,
  required: ['execution', 'maxAddedBindings', 'workerTimeoutSeconds'],
  properties: {
    execution: {
      type: 'object',
      additionalProperties: false,
      required: ['trust', 'minimumIsolation'],
      properties: {
        trust: { enum: ['cooperative', 'untrusted'] },
        minimumIsolation: names,
      },
    },
    maxAddedBindings: count,
    workerTimeoutSeconds: { ...count, minimum: 1, maximum: 2147483 },
    maxRepairAttempts: count,
    added: grant,
    bindings: { ...named, additionalProperties: grant },
    sourceDirectories: names,
    npm: {
      type: 'object',
      propertyNames: { pattern: '^(@[a-z0-9._-]+/)?[a-z0-9][a-z0-9._-]*$' },
      additionalProperties: {
        type: 'string',
        pattern: '^[0-9]+[.][0-9]+[.][0-9]+(-[a-zA-Z0-9.-]+)?$',
      },
    },
  },
};
