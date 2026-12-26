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

import type { DoctorContext, OperationDoctor } from '../../contracts/index.js';
import { string } from '../../shared/json.js';
import type { SdkEvaluatorConfig } from '../shared/evaluator-adapter/configuration.js';
import { plain } from '../shared/evaluator-adapter/data.js';
import { sdkDoctorRules } from '../shared/evaluator-adapter/doctor.js';
import type { SdkDoctorRunner } from '../shared/evaluator-adapter/doctor-sdk.js';
import { prepareEvaluationConfig } from './service.js';

function prepareInferencebenchConfig(
  context: DoctorContext,
): SdkEvaluatorConfig {
  if (
    ['application.harness', 'application.kernel'].includes(
      context.recipe.application.pluginId,
    )
  )
    throw new Error(
      'evaluator.inferencebench requires an Application with the inference-endpoint capability.',
    );
  const endpoint = plain(context.recipe.application.config.endpoint);
  const credentials = plain(context.recipe.application.config.credentials);
  return prepareEvaluationConfig(context.binding.config, {
    execution: {
      model: string(endpoint.model, 'application.config.endpoint.model'),
      baseUrl: 'http://127.0.0.1:1',
      ...(typeof credentials.apiKeyEnv === 'string'
        ? { credentialRef: credentials.apiKeyEnv }
        : {}),
    },
    directory: context.directory,
  });
}

export function createInferencebenchDoctor(
  run?: SdkDoctorRunner,
): OperationDoctor {
  return (context) => [
    ...sdkDoctorRules(context, prepareInferencebenchConfig, run),
    {
      id: 'inference-endpoint',
      reason:
        'The Application creates the endpoint during execution; SDK doctor used a placeholder without establishing service readiness.',
    },
  ];
}

export const inferencebenchDoctor = createInferencebenchDoctor();
