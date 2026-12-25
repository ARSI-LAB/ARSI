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

import { defineContract } from '../contract.js';

export type OperatorbenchInput =
  | {
      action: 'evaluate';
      candidateRef: string;
      caseIds: string[];
    }
  | {
      action: 'full-call';
      candidateRef: string;
      caseIds: string[];
    }
  | {
      action: 'profile';
      candidateRef: string;
      caseIds: string[];
      assessmentMeasurementRef: string;
    };
export type OperatorbenchOutput =
  | {
      action: 'evaluate';
      measurementRef: string;
      format?: 'ascendc' | 'triton-ascend';
    }
  | { action: 'full-call'; measurementRef: string; precisionPassed: boolean }
  | {
      action: 'profile';
      measurementRef: string;
      collectionStatus: 'completed' | 'unavailable';
    };

export const operatorbenchContract = defineContract({
  id: 'contract.operatorbench',
  input_schema: {
    oneOf: ['evaluate', 'profile', 'full-call'].map((action) => ({
      type: 'object',
      additionalProperties: false,
      properties: {
        candidateRef: { type: 'string', minLength: 1 },
        caseIds: {
          type: 'array',
          minItems: 1,
          uniqueItems: true,
          items: { type: 'string', minLength: 1 },
        },
        action: { const: action },
        ...(action === 'profile'
          ? { assessmentMeasurementRef: { type: 'string', minLength: 1 } }
          : {}),
      },
      required: [
        'action',
        'candidateRef',
        'caseIds',
        ...(action === 'profile' ? ['assessmentMeasurementRef'] : []),
      ],
    })),
  },
  output_schema: {
    oneOf: ['evaluate', 'profile', 'full-call'].map((action) => ({
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { const: action },
        measurementRef: { type: 'string', minLength: 1 },
        ...(action === 'full-call'
          ? { precisionPassed: { type: 'boolean' } }
          : {}),
        ...(action === 'evaluate'
          ? { format: { enum: ['ascendc', 'triton-ascend'] } }
          : {}),
        ...(action === 'profile'
          ? { collectionStatus: { enum: ['completed', 'unavailable'] } }
          : {}),
      },
      required: [
        'action',
        'measurementRef',
        ...(action === 'profile' ? ['collectionStatus'] : []),
        ...(action === 'full-call' ? ['precisionPassed'] : []),
      ],
    })),
  },
});
