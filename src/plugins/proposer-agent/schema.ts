import {
  roleNamePattern,
  type AgentRole,
} from '../shared/agent-editing/project.js';
import type { JsonSchema } from '../../contracts/index.js';
import {
  agentConfigSchema,
  type AgentEditingConfig as SharedConfig,
} from '../shared/agent-editing/schema.js';

export type AgentEditingConfig = SharedConfig & {
  editing?: { traceSearch?: boolean; manifest?: boolean; rollback?: boolean };
  subagents?: AgentRole[];
};

export const configSchema: JsonSchema = {
  ...agentConfigSchema,
  if: {
    properties: { evidenceView: { const: 'training-summary' } },
    required: ['evidenceView'],
  },
  then: {
    properties: { editing: { properties: { traceSearch: { const: false } } } },
  },
  properties: {
    ...agentConfigSchema.properties,
    editing: {
      type: 'object',
      additionalProperties: false,
      properties: {
        traceSearch: { type: 'boolean' },
        manifest: { type: 'boolean' },
        rollback: { type: 'boolean' },
      },
      if: { required: ['rollback'], properties: { rollback: { const: true } } },
      then: {
        required: ['manifest'],
        properties: { manifest: { const: true } },
      },
    },
    subagents: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', pattern: roleNamePattern },
          description: { type: 'string', minLength: 1 },
          prompt: { type: 'string', 'x-rsi-path': 'file' },
        },
        required: ['name', 'description', 'prompt'],
      },
    },
  },
};
