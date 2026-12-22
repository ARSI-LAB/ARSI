import type { OperationDefinition } from '../../contracts/index.js';
import {
  operatorbenchContract,
  recordedOperatorbenchContract,
  type RecordedOperatorbenchInput,
  type OperatorbenchInput,
  type OperatorbenchOutput,
} from '../../contracts/plugin-types/operatorbench.js';
import {
  operatorbenchConfigSchema,
  recordedOperatorbenchConfigSchema,
  type OperatorbenchConfig,
} from './schema.js';
import { createOperatorbench } from './service.js';

export { createOperatorbench };

export const operatorbenchDefinition: OperationDefinition<
  OperatorbenchInput,
  OperatorbenchOutput,
  OperatorbenchConfig
> = {
  id: 'evaluator.operatorbench',
  contract: operatorbenchContract,
  configSchema: operatorbenchConfigSchema,
  create: createOperatorbench,
};

export const recordedOperatorbenchDefinition: OperationDefinition<
  RecordedOperatorbenchInput,
  OperatorbenchOutput,
  OperatorbenchConfig
> = {
  id: 'evaluator.operatorbench-recorded',
  contract: recordedOperatorbenchContract,
  configSchema: recordedOperatorbenchConfigSchema,
  create: createOperatorbench,
};
