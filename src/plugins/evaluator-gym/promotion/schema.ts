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

import type { JsonObject } from '../../../contracts/index.js';

export type GymReleaseMetric =
  | 'successRate'
  | 'meanReward'
  | `reward.${string}`;

export type GymReleaseGate = 'paired-mcnemar';

export type GymPromotionConfig = {
  baseUrl: string;
  promotionDefaults: {
    adapter: string;
    benchmark: string;
    seed: number;
    datasetVersion?: string;
    budget?: { timeoutS?: number };
  };
  candidateTransport?: 'directory' | 'upload';
  poll?: { intervalMs?: number; timeoutMs?: number };
  minDelta?: number;
  metric?: GymReleaseMetric;
  /** Release gate: a strict binary pass-rate improvement followed by a
   * significant one-sided exact McNemar test on per-task outcomes. */
  gate?: GymReleaseGate;
  /** Significance level for the paired gate (0 < alpha < 1). */
  alpha?: number;
  /** Minimum number of discordant task pairs needed for a release decision. */
  minDiscordantPairs?: number;
  /** Minimum exact-test power at the observed discordant effect (0.8 <= power <= 1). */
  minPower?: number;
  /** Maximum paired task regressions allowed within any reported task family. */
  familyRegressionBudget?: number;
  /** Minimum paired tasks required before enforcing a family budget. */
  familyRegressionMinTasks?: number;
  /** Maximum allowed drop in the selected aggregate metric. */
  overallRegressionBudget?: number;
};

const text = { type: 'string', minLength: 1 };

export const promotionConfigSchema: JsonObject = {
  type: 'object',
  additionalProperties: false,
  properties: {
    baseUrl: {
      ...text,
      description: 'eval_service base URL, for example http://127.0.0.1:8411',
    },
    promotionDefaults: {
      type: 'object',
      additionalProperties: false,
      properties: {
        adapter: {
          ...text,
          description:
            'Gym harness adapter. Gym owns harness selection; RSI only names it.',
        },
        benchmark: text,
        seed: { type: 'integer' },
        datasetVersion: text,
        budget: {
          type: 'object',
          additionalProperties: false,
          properties: {
            timeoutS: { type: 'integer', minimum: 1 },
          },
        },
      },
      required: ['adapter', 'benchmark', 'seed'],
    },
    candidateTransport: {
      enum: ['directory', 'upload'],
      default: 'directory',
      description:
        'Candidate delivery mode: local staging directory or content-addressed ZIP upload.',
    },
    poll: {
      type: 'object',
      additionalProperties: false,
      properties: {
        intervalMs: { type: 'integer', minimum: 100 },
        timeoutMs: { type: 'integer', minimum: 1000 },
      },
    },
    minDelta: { type: 'number', minimum: 0, default: 0 },
    metric: {
      type: 'string',
      minLength: 1,
      pattern: '^(?:successRate|meanReward|reward\\..+)$',
      default: 'successRate',
      description:
        'Holdout metric recorded for aggregate audit and regression checks. A reward.<name> metric must be present in the holdout report and is compared per task for paired gates.',
    },
    gate: {
      enum: ['paired-mcnemar'],
      default: 'paired-mcnemar',
      description:
        'The only release gate: requires per-task holdout outcomes, more wins than losses, sufficient power, and a significant paired improvement.',
    },
    alpha: {
      type: 'number',
      exclusiveMinimum: 0,
      exclusiveMaximum: 1,
      default: 0.05,
      description: 'Significance level for the paired-mcnemar gate.',
    },
    minDiscordantPairs: {
      type: 'integer',
      minimum: 5,
      default: 5,
      description:
        'Minimum candidate/incumbent discordant task pairs required by the paired-mcnemar gate.',
    },
    minPower: {
      type: 'number',
      minimum: 0.8,
      maximum: 1,
      default: 0.8,
      description:
        'Minimum exact-test power at the observed discordant effect required by the paired-mcnemar gate.',
    },
    familyRegressionBudget: {
      type: 'integer',
      minimum: 0,
      default: 0,
      description:
        'Maximum paired task regressions allowed within any explicitly reported task family.',
    },
    familyRegressionMinTasks: {
      type: 'integer',
      minimum: 1,
      default: 5,
      description:
        'Minimum paired tasks required before enforcing a task-family regression budget.',
    },
    overallRegressionBudget: {
      type: 'number',
      minimum: 0,
      default: 0,
      description:
        'Maximum allowed drop in the selected aggregate holdout metric.',
    },
  },
  required: ['baseUrl', 'promotionDefaults'],
};
