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

import type { DoctorContext, DoctorRule } from '../../contracts/index.js';
import { object } from '../../shared/json.js';
import { parameterFileDoctorRules } from '../shared/parameter-editing/doctor.js';
import { parseOptunaConfig } from './schema.js';
import {
  runOptunaWorker,
  validateOptunaWorkerResponse,
  type OptunaWorker,
} from './worker.js';

export function optunaDoctorRules(
  context: DoctorContext,
  worker: OptunaWorker = runOptunaWorker,
): DoctorRule[] {
  context.signal.throwIfAborted();
  const config = parseOptunaConfig(context.binding.config);
  async function arePythonDependenciesAvailable(
    signal: AbortSignal,
  ): Promise<boolean> {
    const result = await worker(
      config,
      {
        action: 'check',
        sampler: object(config.sampler),
        constraintHandling: config.constraintHandling,
        searchSpace: config.searchSpace,
        history: [],
      },
      signal,
    );
    validateOptunaWorkerResponse(result, 'check');
    return true;
  }
  return [
    ...parameterFileDoctorRules(context),
    {
      id: 'python-dependencies',
      check: arePythonDependenciesAvailable,
      reason:
        'Install the required Python, Optuna and NumPy versions in the configured Python environment.',
    },
  ];
}
