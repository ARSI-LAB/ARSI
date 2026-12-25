// Copyright 2026 Huawei Technologies Co., Ltd.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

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
