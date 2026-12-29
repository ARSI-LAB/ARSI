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

import {
  greedyConfig,
  proposalBindings,
} from '../../policies/greedy/preset.js';
import type { JsonObject } from '../../contracts/json.js';
import { object, unknownKeys } from '../../shared/json.js';
// The supervisor needs identity before a worker may resolve user inputs.
export function shorthandIdentity(raw: JsonObject) {
  if (raw.schemaVersion !== undefined || raw.algorithm === undefined) return;
  if (raw.algorithm !== 'greedy')
    throw new Error(
      'Expected algorithm: greedy. Select resources or source with optimization.editable.',
    );
  const editable = object(raw.optimization, 'optimization').editable;
  const source = Array.isArray(editable)
    ? editable.includes('source')
    : object(editable).source === true;
  return {
    id: source ? 'native-source' : 'native-skill',
    policy: 'policy.greedy',
  };
}

export function shortOptimization(input: JsonObject) {
  unknownKeys(
    input,
    [
      'evaluation',
      'worker',
      'memory',
      'watchdog',
      'algorithm',
      'optimization',
      'iterations',
      'budget',
    ],
    'greedy recipe',
  );
  const optimization = object(input.optimization, 'optimization');
  if (
    optimization.discovery !== undefined &&
    typeof optimization.discovery !== 'boolean'
  )
    throw new Error('optimization.discovery must be a boolean');
  return optimization;
}

export function greedyDeclaration(
  input: JsonObject,
  optimization: JsonObject,
  { template, benchmark, run }: import('./harness-recipe.js').ResolvedHarness,
  {
    id,
    config: application,
    filesMode,
  }: Awaited<ReturnType<typeof import('../builtins.js').planHarnessTarget>>,
) {
  const proposals = proposalBindings(
    input,
    optimization,
    application,
    filesMode,
  );
  if (run.sampling !== undefined)
    throw new Error(
      'Use fixed run.unitIds or a deterministic slice for optimization',
    );
  return {
    schemaVersion: 'rsi.recipe/v1',
    id,
    ...(input.memory !== undefined ? { memory: input.memory } : {}),
    reflection: false,
    application: {
      plugin: 'application.harness',
      config: application,
    },
    policy: {
      id: shorthandIdentity(input)!.policy,
      config: greedyConfig(optimization, benchmark, run, input.iterations),
    },
    bindings: {
      ...proposals,
      evaluator: { plugin: 'evaluator.agentbench', config: template },
    },
    ...(input.watchdog !== undefined ? { watchdog: input.watchdog } : {}),
    ...(input.budget ? { budget: input.budget } : {}),
  };
}
