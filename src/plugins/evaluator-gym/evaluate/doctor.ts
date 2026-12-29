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

import type { DoctorContext, DoctorRule } from '../../../contracts/index.js';
import { isHttpUrl } from '../../shared/doctor/checks.js';
import type { GymConfig } from './schema.js';
import { resolveGymConfig } from './service.js';

export function gymDoctor(context: DoctorContext<GymConfig>): DoctorRule[] {
  context.signal.throwIfAborted();
  function isConfigurationValid(signal: AbortSignal): boolean {
    signal.throwIfAborted();
    return isHttpUrl(resolveGymConfig(context.binding.config).baseUrl);
  }
  function hasCandidateTreeApplication(signal: AbortSignal): boolean {
    signal.throwIfAborted();
    return context.recipe.application.pluginId === 'application.files';
  }
  return [
    {
      id: 'application',
      check: hasCandidateTreeApplication,
      reason:
        'evaluator.gym requires application.files; use evaluator.agentbench with application.harness for Solver-backed evaluation.',
    },
    {
      id: 'configuration',
      check: isConfigurationValid,
      reason:
        'Set baseUrl to a valid URL using HTTP(S) without embedded credentials, or correct the environment variable it references.',
    },
    {
      id: 'eval-service',
      reason:
        'Doctor does not contact Gym; start the Gym environment and wait for its adapters before submitting evaluations.',
    },
  ];
}
