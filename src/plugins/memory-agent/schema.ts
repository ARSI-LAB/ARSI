import type { JsonObject } from '../../contracts/index.js';
import { memoryCallRefSchema } from '../../contracts/plugin-types/memory.js';

export type MemoryAgentConfig = { agentRef: string; policyRef: string };
const text = { type: 'string', minLength: 1, pattern: '\\S' };
export const configSchema: JsonObject = {
  type: 'object',
  additionalProperties: false,
  required: ['agentRef', 'policyRef'],
  properties: {
    agentRef: { ...text, 'x-rsi-binding': 'contract.agent' },
    policyRef: { ...text, default: 'policy.memory.dreaming' },
  },
};
export const assignmentsSchema: JsonObject = {
  type: 'array',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['calls', 'focus'],
    properties: {
      calls: {
        type: 'array',
        items: memoryCallRefSchema,
        uniqueItems: true,
        minItems: 1,
      },
      focus: text,
      compare: { type: 'array', items: memoryCallRefSchema, uniqueItems: true },
      experienceIds: { type: 'array', items: text, uniqueItems: true },
      observationIds: { type: 'array', items: text, uniqueItems: true },
    },
  },
};
export const reviewSchema: JsonObject = {
  type: 'object',
  additionalProperties: false,
  required: ['reviewed', 'report'],
  properties: { reviewed: { type: 'boolean' }, report: text },
};
