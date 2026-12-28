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

export type GymReleaseMetric = 'successRate' | 'meanReward';

export type GymPromotionConfig = {
  baseUrl: string;
  promotionDefaults: {
    adapter: string;
    benchmark: string;
    seed: number;
    datasetVersion?: string;
    budget?: { timeoutS?: number };
  };
  poll?: { intervalMs?: number; timeoutMs?: number };
  minDelta?: number;
  metric?: GymReleaseMetric;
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
    poll: {
      type: 'object',
      additionalProperties: false,
      properties: {
        intervalMs: { type: 'integer', minimum: 100 },
        timeoutMs: { type: 'integer', minimum: 1000 },
      },
    },
    minDelta: {
      type: 'number',
      minimum: 0,
      default: 0,
      description:
        'The comparable holdout metric must improve by strictly more than minDelta. Equality keeps the original incumbent.',
    },
    metric: {
      enum: ['successRate', 'meanReward'],
      default: 'successRate',
      description:
        'Effective holdout objective; successRate uses pass_rate and meanReward uses reward_mean.',
    },
  },
  required: ['baseUrl', 'promotionDefaults'],
};
