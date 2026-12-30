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

export const configSchema = {
  type: 'object',
  properties: {
    k: {
      'x-rsi-tunable': true,
      type: 'integer',
      minimum: 1,
      maximum: 10,
      default: 1,
    },
    concurrency: {
      description: 'Maximum concurrent exploration slots within each task.',
      type: 'integer',
      minimum: 1,
      maximum: 64,
      default: 1,
    },
    dataset: {
      type: 'object',
      properties: {
        taskIds: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
          minItems: 1,
          uniqueItems: true,
        },
      },
      required: ['taskIds'],
      additionalProperties: false,
    },
  },
  required: ['dataset'],
  additionalProperties: false,
};

export const outputSchema = {
  type: 'object',
  properties: {
    baseline: { type: 'string', minLength: 1 },
    deliveries: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          candidateRef: { type: 'string', minLength: 1 },
          measurementRef: { type: 'string', minLength: 1 },
          decisionRef: { type: 'string', minLength: 1 },
        },
        required: ['candidateRef', 'measurementRef', 'decisionRef'],
        additionalProperties: false,
      },
    },
    missingDeliveries: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          taskId: { type: 'string', minLength: 1 },
          reason: { type: 'string', minLength: 1 },
        },
        required: ['taskId', 'reason'],
        additionalProperties: false,
      },
    },
  },
  required: ['baseline', 'deliveries', 'missingDeliveries'],
  additionalProperties: false,
};
