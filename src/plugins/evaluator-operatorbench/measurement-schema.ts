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

const text = { type: 'string', minLength: 1 };
const hashSchema = {
  type: 'string',
  pattern: '^[a-f0-9]{64}$',
};
export const sdkConditionsSchema = recordSchema({
  mode: { const: 'sdk' },
  taskDigest: hashSchema,
  adapterDigest: hashSchema,
  sdkBuildDigest: hashSchema,
  evaluation: { type: ['object', 'null'] },
});
export const sdkProvenanceSchema = recordSchema({
  mode: { const: 'sdk' },
  sourceDigest: hashSchema,
  sourceBundleDigest: hashSchema,
  artifactRef: text,
  runId: { type: ['string', 'null'] },
  attemptId: { type: ['string', 'null'] },
  realNpuRuns: { type: 'null' },
  cleanup: { enum: ['confirmed', 'unknown'] },
});
const requiredDetails = {
  mode: { const: 'sdk' },
  operation: { enum: ['evaluate', 'profile', 'full-call'] },
  sourceDigest: hashSchema,
  sourceBundleDigest: hashSchema,
  caseId: text,
  assessment: { type: ['object', 'null'] },
  profile: { type: ['object', 'null'] },
};
export const sdkDetailsSchema = recordSchema(
  {
    ...requiredDetails,
    hotspots: { type: 'object' },
    fullCall: { type: 'object' },
  },
  Object.keys(requiredDetails),
);

export const sdkCaseSummarySchema = recordSchema({
  operation: requiredDetails.operation,
  cases: { type: 'array', minItems: 1, items: { type: 'object' } },
  metrics: { type: 'object' },
  profile: requiredDetails.profile,
});
