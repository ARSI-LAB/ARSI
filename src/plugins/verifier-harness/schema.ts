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

import { recordSchema } from '../../contracts/models/measurement.js';
import type { JsonObject } from '../../contracts/index.js';

export const criteria = {
  'requirement-understanding':
    'Identifies deliverables, constraints, exceptions and forbidden actions.',
  'information-gathering':
    'Reads relevant sources and rules and resolves conflicting evidence.',
  planning:
    'Orders dependent work and decomposes complex tasks proportionately.',
  'tool-use':
    'Selects suitable tools and arguments and uses their results correctly.',
  'skill-use':
    'Discovers and applies available, relevant skills. Unknown if availability or activation is unclear.',
  reasoning:
    'Applies business rules, transformations and calculations correctly.',
  verification:
    'Reopens the result and independently derives expected values. Structural or self-consistency checks alone are partial when semantic checks matter.',
  recovery:
    'Detects an error, corrects its cause and verifies recovery. Not applicable without an error.',
  efficiency:
    'Avoids redundant work, repeated failed approaches and needless tool calls.',
  delivery:
    'Delivers the requested artifacts and makes completion claims supported by evidence.',
};
const ids = Object.keys(criteria);
export const extensionSchema = recordSchema({
  dimensions: {
    type: 'array',
    minItems: 1,
    maxItems: 10,
    items: recordSchema({
      id: {
        type: 'string',
        pattern: '^[a-z][a-z0-9-]{0,47}$',
        not: { enum: [...ids, 'constructor', 'prototype'] },
      },
      criterion: { type: 'string', pattern: '\\S', maxLength: 400 },
    }),
  },
});
export type RubricExtension = {
  dimensions: { id: string; criterion: string }[];
};
export type Rubric = Record<string, string>;
export type Grade = 'pass' | 'partial' | 'fail' | 'unknown' | 'not-applicable';
export type Ratings = Record<
  string,
  { grade: Grade; steps?: number[]; issue?: number }
>;

export type VerifierConfig = {
  agentRef: string;
  rubric: {
    enabled: boolean;
    preset: 'harness-general';
    dimensions: (keyof typeof criteria)[];
    extensions: string[];
  };
  rollout: {
    concurrency: number;
    maxEvidenceBytes: number;
    trajectory: {
      toolResults: 'omit' | 'errors-only' | 'preview';
      previewChars: number;
      allowEvidenceLookup: boolean;
      maxToolResultBytes: number;
    };
  };
  differential: {
    enabled: boolean;
    maxPairs: number;
    scoreDeltaThreshold: number;
    analysisMode: 'selective' | 'all';
  };
  aggregation: { topK: number; ranking: 'impact' | 'frequency' | 'regression' };
};

const limit = (value: number, max: number, min = 1) => ({
  type: 'integer',
  default: value,
  minimum: min,
  maximum: max,
});
const section = (properties: Parameters<typeof recordSchema>[0]) => ({
  ...recordSchema(properties, []),
  default: {},
});
export const configSchema = recordSchema(
  {
    agentRef: {
      type: 'string',
      minLength: 1,
      'x-rsi-binding': 'contract.agent',
    },
    rubric: section({
      enabled: { type: 'boolean', default: true },
      preset: { const: 'harness-general', default: 'harness-general' },
      dimensions: {
        type: 'array',
        minItems: 1,
        uniqueItems: true,
        items: { enum: ids },
        default: ids,
      },
      extensions: {
        type: 'array',
        maxItems: 5,
        uniqueItems: true,
        items: { type: 'string', minLength: 1, 'x-rsi-path': 'file' },
        default: [],
      },
    }),
    rollout: section({
      concurrency: limit(2, 16),
      maxEvidenceBytes: limit(65536, 1048576, 4096),
      trajectory: section({
        toolResults: {
          enum: ['omit', 'errors-only', 'preview'],
          default: 'preview',
        },
        previewChars: limit(200, 4096),
        allowEvidenceLookup: { type: 'boolean', default: true },
        maxToolResultBytes: limit(4096, 65536, 128),
      }),
    }),
    differential: section({
      enabled: { type: 'boolean', default: true },
      maxPairs: limit(10, 1000, 0),
      scoreDeltaThreshold: { type: 'number', minimum: 0, default: 0.05 },
      analysisMode: { enum: ['all', 'selective'], default: 'selective' },
    }),
    aggregation: section({
      topK: limit(5, 20),
      ranking: {
        enum: ['impact', 'frequency', 'regression'],
        default: 'impact',
      },
    }),
  },
  ['agentRef'],
);

const text = { type: 'string', pattern: '\\S', maxLength: 480 };
const list = { type: 'array', maxItems: 6, items: text };
const steps = {
  type: 'array',
  items: { type: 'integer', minimum: 1 },
  uniqueItems: true,
  maxItems: 12,
};
export type Issue = {
  problem: string;
  observation: string;
  hypothesis: string;
  confidence: 'low' | 'medium' | 'high';
  steps: number[];
  checkIds: string[];
  direction: string;
};
export type Diagnosis = {
  ratings?: Ratings;
  completion: string;
  limitations: string[];
  preserve: string[];
  issues: Issue[];
};
function ratingFields(rubric: Rubric, comparison: boolean): JsonObject {
  if (!Object.keys(rubric).length) return {};
  const rating = recordSchema(
    {
      grade: { enum: ['pass', 'partial', 'fail', 'unknown', 'not-applicable'] },
      steps: { ...steps, minItems: 1, maxItems: 3 },
      ...(comparison
        ? {}
        : { issue: { type: 'integer', minimum: 1, maximum: 6 } }),
    },
    ['grade'],
  );
  return {
    ratings: recordSchema(
      Object.fromEntries(Object.keys(rubric).map((id) => [id, rating])),
    ),
  };
}
export const diagnosisSchema = (rubric: Rubric): JsonObject =>
  recordSchema({
    ...ratingFields(rubric, false),
    completion: text,
    limitations: list,
    preserve: list,
    issues: {
      type: 'array',
      maxItems: 6,
      items: recordSchema({
        problem: text,
        observation: text,
        hypothesis: text,
        confidence: { enum: ['low', 'medium', 'high'] },
        steps,
        checkIds: list,
        direction: text,
      }),
    },
  });
export type Difference = {
  ratings?: Ratings;
  observation: string;
  cause: string;
  action: string;
  beforeSteps: number[];
  afterSteps: number[];
  hypothesisStatus: string;
  direction: string;
};
export const differenceSchema = (rubric: Rubric): JsonObject =>
  recordSchema({
    ...ratingFields(rubric, true),
    observation: text,
    cause: text,
    action: {
      enum: [
        'preserve',
        'refine',
        'replace',
        'investigate-activation',
        'revert',
        'repeat',
      ],
    },
    beforeSteps: steps,
    afterSteps: steps,
    hypothesisStatus: { enum: ['supported', 'contradicted', 'uncertain'] },
    direction: text,
  });
export type Partition = {
  clusters: { problem: string; direction: string; members: number[] }[];
};
export const partitionSchema = recordSchema({
  clusters: {
    type: 'array',
    minItems: 1,
    items: recordSchema({
      problem: text,
      direction: text,
      members: {
        type: 'array',
        minItems: 1,
        uniqueItems: true,
        items: { type: 'integer', minimum: 0 },
      },
    }),
  },
});
