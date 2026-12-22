import * as sdk from 'arsi-evaluator';
import type { JsonObject } from '../../contracts/index.js';
import { recordSchema } from '../../contracts/models/measurement.js';
import type { EvaluatorConfig } from '../shared/evaluator-adapter/configuration.js';

export type OperatorbenchConfig = EvaluatorConfig & {
  task: {
    directory: string;
    requireReplay?: true;
    recordedRanking?: boolean;
    profileLayouts?: boolean;
  };
};

function configSchema(recorded: boolean): JsonObject {
  return {
    type: 'object',
    properties: {
      task: recordSchema(
        {
          directory: {
            type: 'string',
            minLength: 1,
            'x-rsi-path': 'directory',
          },
          requireReplay: { const: true },
          recordedRanking: { const: recorded },
          profileLayouts: recorded ? { type: 'boolean' } : { const: false },
        },
        recorded ? ['directory', 'recordedRanking'] : ['directory'],
      ),
    },
    required: ['task', 'benchmark'],
  };
}
export const operatorbenchConfigSchema = configSchema(false);
export const recordedOperatorbenchConfigSchema = configSchema(true);

/** Reject incompatible opt-in tasks before the first charged verification. */
export function checkRecordedTask(
  config: JsonObject,
  hasReplay: boolean,
  format?: unknown,
  evaluator: object = sdk,
): void {
  if (config.profileLayouts && !config.recordedRanking)
    throw new Error('profileLayouts requires recordedRanking');
  if (!config.recordedRanking) return;
  if (!hasReplay)
    throw new Error('Recorded ranking requires task.replay: replay.py');
  if (format !== undefined && format !== 'ascendc')
    throw new Error('Recorded ranking requires an Ascend C task');
  if (
    !('parseKernelRecordedTiming' in evaluator) ||
    typeof evaluator.parseKernelRecordedTiming !== 'function'
  )
    throw new Error(
      'The installed arsi-evaluator does not support recorded timing. Update the SDK or disable recordedRanking and profileLayouts.',
    );
}
