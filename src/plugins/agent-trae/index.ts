import type {
  AgentInput,
  AgentOutput,
  OperationDefinition,
} from '../../contracts/index.js';
import { agentContract } from '../../contracts/plugin-types/index.js';
import { configSchema, type AgentTraeConfig } from './schema.js';
import { createAgentTrae } from './service.js';

export const traeDefinition: OperationDefinition<
  AgentInput,
  AgentOutput,
  AgentTraeConfig
> = {
  id: 'agent.trae',
  description: 'Execute agent tasks through the TRAE CLI app-server.',
  contract: agentContract,
  configSchema,
  create: createAgentTrae,
};
