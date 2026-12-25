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
  checkCredentialUrl,
  collectCredentialReferences,
  isCredentialName,
} from 'arsi-evaluator';
import type { JsonObject } from '../../../contracts/json.js';
import { object } from '../../../shared/json.js';

const applicationId = 'application.harness';
const evaluatorId = 'evaluator.agentbench';

export function isHarnessEvaluation(application: unknown, evaluator: unknown) {
  return application === applicationId && evaluator === evaluatorId;
}

// Identify the binding before resolving the Solver, build or resource inputs.
export function harnessEvaluator(recipe: JsonObject) {
  const app = object(recipe.application ?? {});
  if (app.plugin !== applicationId) return;
  const evaluator = object(object(recipe.bindings ?? {}).evaluator ?? {});
  if (evaluator.plugin === evaluatorId) return evaluator;
}

export { collectCredentialReferences as harnessCredentials };

// Even native authentication with no explicit references needs override checks.
export function checkHarnessOverrides(
  environment: JsonObject,
  protectedNames: Iterable<string>,
) {
  const canonical = (name: string) =>
    process.platform === 'win32' ? name.toUpperCase() : name;
  const names = new Set([...protectedNames].map(canonical));
  for (const [key, value] of Object.entries(environment)) {
    if (names.has(canonical(key)) || isCredentialName(key))
      throw new Error('Watchdog cannot override an authentication credential');
    if (typeof value === 'string')
      checkCredentialUrl(value, 'Watchdog environment');
  }
}
