import { defineContract } from '../contract.js';
import type { JsonObject } from '../json.js';

export type MetricSelectorInput = {
  incumbentMeasurementRef: string;
  candidateMeasurementRef: string;
};
export type MetricSelectorOutput = {
  accepted: boolean;
  candidateMeasured?: boolean;
  candidateFeasible: boolean;
  selectedCandidateRef: string;
  reason: string;
  decisionRef: string;
  selectionDecisionRef?: string;
  measurementRef: string;
  metric: string;
  incumbentValue: number;
  candidateValue: number | null;
  selectedValue: number;
  noise?: {
    candidateNoise?: JsonObject | null;
    incumbentNoise?: JsonObject | null;
    gainPct?: number | null;
  };
  failureAttribution?: {
    failureClass?: string | null;
    retrySuggestion?: string | null;
    reason?: string | null;
  } | null;
};

export const metricSelectorContract = defineContract({
  id: 'contract.selector-metrics',
  input_schema: {
    additionalProperties: false,
    properties: {
      candidateMeasurementRef: {
        minLength: 1,
        type: 'string',
      },
      incumbentMeasurementRef: {
        minLength: 1,
        type: 'string',
      },
    },
    required: ['incumbentMeasurementRef', 'candidateMeasurementRef'],
    type: 'object',
  },
  output_schema: {
    additionalProperties: false,
    properties: {
      noise: {
        type: 'object',
      },
      failureAttribution: {
        type: 'object',
      },
      accepted: {
        type: 'boolean',
      },
      candidateFeasible: {
        type: 'boolean',
      },
      candidateMeasured: {
        type: 'boolean',
      },
      candidateValue: {
        type: ['number', 'null'],
      },
      decisionRef: {
        minLength: 1,
        type: 'string',
      },
      selectionDecisionRef: {
        minLength: 1,
        type: 'string',
      },
      incumbentValue: {
        type: 'number',
      },
      measurementRef: {
        minLength: 1,
        type: 'string',
      },
      metric: {
        minLength: 1,
        type: 'string',
      },
      reason: {
        type: 'string',
      },
      selectedCandidateRef: {
        minLength: 1,
        type: 'string',
      },
      selectedValue: {
        type: 'number',
      },
    },
    required: [
      'accepted',
      'candidateFeasible',
      'selectedCandidateRef',
      'reason',
      'decisionRef',
      'measurementRef',
      'metric',
      'incumbentValue',
      'candidateValue',
      'selectedValue',
    ],
    type: 'object',
  },
});
