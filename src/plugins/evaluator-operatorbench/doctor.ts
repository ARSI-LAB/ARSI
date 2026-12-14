import { join } from 'node:path';
import type { DoctorContext, OperationDoctor } from '../../contracts/index.js';
import { object, string } from '../../shared/json.js';
import type { SdkEvaluatorConfig } from '../shared/evaluator-adapter/configuration.js';
import { sdkDoctorRules } from '../shared/evaluator-adapter/doctor.js';
import type { SdkDoctorRunner } from '../shared/evaluator-adapter/doctor-sdk.js';
import { loadOperatorTask } from '../shared/operator-task.js';
import { prepareEvaluationConfig } from './service.js';

async function prepareOperatorbenchConfig(
  context: DoctorContext,
): Promise<SdkEvaluatorConfig> {
  const config = object(context.binding.config.task, 'task');
  const task = await loadOperatorTask(
    string(config.directory, 'task.directory'),
    config.requireReplay === true,
  );
  return prepareEvaluationConfig(context.binding.config, {
    selected: task.cases[0]!,
    operation: 'evaluate',
    directory: context.directory,
    manifest: join(context.directory, 'manifest.json'),
  });
}

export function createOperatorbenchDoctor(
  run?: SdkDoctorRunner,
): OperationDoctor {
  return (context) => sdkDoctorRules(context, prepareOperatorbenchConfig, run);
}

export const operatorbenchDoctor = createOperatorbenchDoctor();
