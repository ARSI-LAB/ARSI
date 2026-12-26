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

import type { JsonObject } from '../../contracts/index.js';
import { recordSchema } from '../../contracts/models/measurement.js';
import type { EvaluatorConfig } from '../shared/evaluator-adapter/configuration.js';

export type OperatorbenchConfig = EvaluatorConfig & {
  task: { directory: string; requireReplay?: true };
};

export const operatorbenchConfigSchema: JsonObject = {
  type: 'object',
  properties: {
    task: recordSchema(
      {
        directory: { type: 'string', minLength: 1, 'x-rsi-path': 'directory' },
        requireReplay: { const: true },
      },
      ['directory'],
    ),
  },
  required: ['task', 'benchmark'],
};
