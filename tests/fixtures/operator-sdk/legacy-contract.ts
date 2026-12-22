// Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
import { defineContract } from '../../../src/contracts/index.js';

// Freeze the public schemas from 6ec1de75 independently of the installed evaluator.
export const legacyOperatorbenchContract = defineContract({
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
