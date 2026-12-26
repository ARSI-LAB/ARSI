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

import { resolve } from 'node:path';
import { object, string } from '../../shared/json.js';
import type { JsonObject } from '../../contracts/index.js';
import type {
  EvaluatorConfig,
  SdkEvaluatorConfig,
} from '../shared/evaluator-adapter/configuration.js';

export { configSchema } from '../shared/evaluator-adapter/configuration.js';
/** AgentBench requires the Recipe to supply complete SDK services. */
export type AgentbenchConfig = EvaluatorConfig &
  Required<Pick<SdkEvaluatorConfig, 'services'>>;

export function evaluationResources(
  config: JsonObject,
): { pointer: string; reference: string; kind: 'directory' }[] {
  const benchmark = object(config.benchmark ?? {});
  if (benchmark.name !== 'workbuddy') return [];
  const source = object(object(benchmark.config).source, 'WorkBuddy source');
  if (source.kind !== 'local')
    throw new Error(
      'Official WorkBuddy evaluation requires a pinned local source',
    );
  const path = string(source.path);
  const env = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(path);
  const reference = resolve(env ? string(process.env[env[1]!], env[1]!) : path);
  return [
    { pointer: '/benchmark/config/source/path', reference, kind: 'directory' },
  ];
}
