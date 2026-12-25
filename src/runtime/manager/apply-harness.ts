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
  installCandidate,
  rollbackCandidate,
  type Destination,
  type DeliveryOptions,
} from '../builtins.js';
import { uninstalledControls } from '../../plugins/shared/evaluator-adapter/harness-config.js';
export type { DeliveryOptions, Destination };
import { harnessBinding } from '../../plugins/shared/evaluator-adapter/harness-runtime.js';
import { authoredProposal, selectedCandidate } from './export-harness.js';
import type { Manager } from './index.js';
import { object, string } from '../../shared/json.js';

export async function applyHarness(
  manager: Manager,
  id: string,
  request: Destination,
  options: DeliveryOptions,
) {
  const record = await manager.get(id);
  const locked = await manager.facts.read('definitions', id);
  const recipe = object(locked.recipe);
  const app = object(recipe.application);
  const appConfig = object(app.config);
  const binding = harnessBinding(recipe);
  if (!binding)
    throw new Error('Native delivery requires a resource experiment');
  const { name, options: config, runtime } = binding;
  const baselineRef = string(object(record.application).initialCandidateRef);
  const candidateRef = selectedCandidate(record, options.candidate);
  const artifact = async (ref: string) => {
    const facts = await manager.records(id).read('candidates', ref);
    if (facts.experimentId !== id || facts.ref !== ref)
      throw new Error('Candidate identity mismatch');

    return string(facts.artifactRef);
  };
  const plan = await installCandidate({
    store: manager.artifactsFor(id),
    appConfig,
    targetSchema: object(record.application).target,
    name,
    request,
    options,
    locked,
    runtime,
    baselineArtifact: await artifact(baselineRef),
    candidateArtifact: await artifact(candidateRef),
    authored: authoredProposal(recipe),
  });
  const controls = uninstalledControls(config);
  if (controls.length)
    plan.limitations.push(
      'These evaluation controls are not installed: ' + controls.join(', '),
    );
  return {
    baselineRef,
    candidateRef,

    ...plan,
  };
}
export async function rollbackHarness(
  receipt: string,
  request: Destination,
  confirm: boolean,
  experiment?: { id: string; manager: Manager },
) {
  const locked = experiment
    ? await experiment.manager.facts.read('definitions', experiment.id)
    : undefined;
  const solver = locked
    ? string(object(object(object(locked.recipe).application).config).harness)
    : (request.solver ?? 'codex');
  return rollbackCandidate(solver, request, receipt, confirm, locked);
}
