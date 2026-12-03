import type { JsonObject } from '../json.js';
import { defineContract } from '../contract.js';

export type AgentInput = {
  /** Complete user task text, forwarded verbatim by the backend. */
  message: string;
  cwd: string;
  role?: string;
  /** Omit to receive the final reply as { text } without JSON constraints. */
  outputSchema?: JsonObject;
  /** Ordered relative workspace directories to capture after a successful free-text call. */
  capture?: string[];
};

export type AgentOutput = JsonObject;

export const agentContract = defineContract({
  id: 'contract.agent',
  input_schema: {
    additionalProperties: false,
    properties: {
      cwd: { type: 'string', minLength: 1 },
      role: { type: 'string', pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$' },
      message: { type: 'string', minLength: 1, pattern: '\\S' },
      outputSchema: { type: 'object' },
      capture: {
        type: 'array',
        minItems: 1,
        maxItems: 6,
        uniqueItems: true,
        items: {
          type: 'string',
          pattern: '^[a-zA-Z0-9_-]+(?:/[a-zA-Z0-9_-]+)*$',
        },
      },
    },
    required: ['message', 'cwd'],
    type: 'object',
  },
  output_schema: { type: 'object' },
});
