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

export type RecordedOperatorbenchInput =
  | Extract<OperatorbenchInput, { action: 'profile' }>
  | (Exclude<OperatorbenchInput, { action: 'profile' }> & {
      pairedIncumbentMeasurementRef?: string;
    });

function inputSchema(recorded: boolean) {
  return {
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
          : recorded
            ? {
                pairedIncumbentMeasurementRef: { type: 'string', minLength: 1 },
              }
            : {}),
      },
      required: [
        'action',
        'candidateRef',
        'caseIds',
        ...(action === 'profile' ? ['assessmentMeasurementRef'] : []),
      ],
    })),
  };
}

export const operatorbenchContract = defineContract({
  id: 'contract.operatorbench',
  input_schema: inputSchema(false),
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

export const recordedOperatorbenchContract = defineContract({
  id: 'contract.operatorbench-recorded',
  input_schema: inputSchema(true),
  output_schema: operatorbenchContract.output_schema,
});
