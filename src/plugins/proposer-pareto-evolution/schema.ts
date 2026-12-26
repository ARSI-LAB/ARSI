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

import type { JsonObject } from '../../contracts/index.js';

export type PromptModule = {
  /** Stable module identity used for rotation and merge bookkeeping. */
  id: string;
  /** Candidate-relative path edited by a mutation or merge. */
  path: string;
};

export type ParetoEvolutionSettings = {
  feedbackTaskIds: string[];
  selectionTaskIds: string[];
  maxRounds: number;
  maxRollouts: number;
  minibatchSize: number;
  feedbackSampling?: 'random' | 'coverage-first';
  paretoSize: number;
  seed: number;
  crossoverEvery: number;
  modules: PromptModule[];
  goal: string;
  editConstraints?: JsonObject;
};

export type ParetoEvolutionConfig = Omit<
  ParetoEvolutionSettings,
  'feedbackTaskIds' | 'selectionTaskIds'
>;

export const stringArray = (minItems: number): JsonObject => ({
  type: 'array',
  minItems,
  uniqueItems: true,
  items: { type: 'string', minLength: 1 },
});

export const configSchema: JsonObject = {
  type: 'object',
  additionalProperties: false,
  required: [
    'maxRounds',
    'maxRollouts',
    'minibatchSize',
    'paretoSize',
    'seed',
    'crossoverEvery',
    'modules',
    'goal',
  ],
  properties: {
    maxRounds: { type: 'integer', minimum: 0, maximum: 100000 },
    maxRollouts: { type: 'integer', minimum: 0, maximum: 1000000000 },
    minibatchSize: { type: 'integer', minimum: 1, maximum: 100000 },
    feedbackSampling: { enum: ['random', 'coverage-first'] },
    paretoSize: { type: 'integer', minimum: 1, maximum: 100000 },
    seed: { type: 'integer', minimum: 0, maximum: 2147483647 },
    crossoverEvery: { type: 'integer', minimum: 0, maximum: 100000 },
    modules: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'path'],
        properties: {
          id: { type: 'string', minLength: 1 },
          path: { type: 'string', minLength: 1 },
        },
      },
    },
    goal: { type: 'string', minLength: 1 },
    editConstraints: { type: 'object' },
  },
};
