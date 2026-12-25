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

export type InferencebenchInput = {
  candidateRef: string;
  concurrency?: number;
  /** The Runtime hashes this input to distinguish repeated samples in the same parent call. */
  sampleId?: string;
};

export type InferencebenchOutput = { measurementRef: string };

export const inferencebenchContract = defineContract({
  id: 'contract.inferencebench',
  input_schema: {
    additionalProperties: false,
    properties: {
      candidateRef: { minLength: 1, type: 'string' },
      concurrency: { type: 'integer', minimum: 1 },
      sampleId: { type: 'string', minLength: 1 },
    },
    required: ['candidateRef'],
    type: 'object',
  },
  output_schema: {
    additionalProperties: false,
    properties: {
      measurementRef: { minLength: 1, type: 'string' },
    },
    required: ['measurementRef'],
    type: 'object',
  },
});
