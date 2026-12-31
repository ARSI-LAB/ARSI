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

import type {
  CallSummary,
  MeasurementSummary,
} from '../../contracts/observation.js';
import { sessionLabel, type HarnessStage } from './session-label-model.js';

export function callLabels(
  call: CallSummary,
  calls: readonly CallSummary[],
  stages: ReadonlyMap<string, HarnessStage> = new Map(),
  byId: ReadonlyMap<string, CallSummary> = new Map(
    calls.map((item) => [item.callId, item]),
  ),
): {
  title: string;
  session: string | null;
  plugins: string;
  path: string | null;
  parent: string | null;
} {
  let owner = call;
  const seen = new Set<string>();
  while (isAgentCall(owner) && owner.parentCallId && !seen.has(owner.callId)) {
    seen.add(owner.callId);
    const parent = byId.get(owner.parentCallId);
    if (!parent) break;
    owner = parent;
  }
  const names: Record<string, string> = {
    memory: 'Memory',
    reflection: 'Reflection',
    proposer: 'Proposer',
    selector: 'Selector',
    evaluator: 'Evaluator',
    application: 'Application',
    agent: 'Agent',
  };
  const roles: Record<string, string> = {
    invariantProposer: 'Inv Proposer',
    domainProposer: 'Domain Proposer',
    composer: 'Composer',
    proposer: 'Proposer',
    prelude: 'Preparation',
    sampling: 'Measurement sampling',
    ledger: 'Ledger',
    framework: 'Grid proposer',
    sweep: 'Concurrency sweep',
    close: 'Summary',
  };
  let component = isAgentCall(owner)
    ? 'Agent'
    : (roles[owner.bindingId] ??
      (owner.pluginId.startsWith('proposer.')
        ? owner.bindingId
        : names[owner.pluginId.split('.')[0]!]) ??
      owner.bindingId);
  const stage = stages.get(owner.callId);
  if (owner.pluginId.startsWith('evaluator.') && stage)
    component += ` · ${stage.variant === 'Invariant' ? 'Inv' : stage.variant}`;

  const path =
    owner.path && !owner.path.startsWith('call-') ? owner.path : null;
  let scope = owner;
  const ancestors = new Set<string>();
  while (
    !scope.triggerPath &&
    scope.path?.startsWith('call-') &&
    scope.parentCallId &&
    !ancestors.has(scope.callId)
  ) {
    ancestors.add(scope.callId);
    const parent = byId.get(scope.parentCallId);
    if (!parent) break;
    scope = parent;
  }
  const sessionPath = scope.triggerPath ?? scope.path;
  const session = stage?.session ?? sessionLabel(scope.sessionId);
  return {
    title: component,
    session:
      session ??
      (scope.stepPath?.at(-1) === 'baseline' || sessionPath === 'steps/baseline'
        ? 'Baseline'
        : null),
    plugins:
      owner.callId === call.callId
        ? call.pluginId
        : `${owner.pluginId} → ${call.pluginId}`,
    path,
    parent: call.parentCallId
      ? (byId.get(call.parentCallId)?.pluginId ?? null)
      : null,
  };
}

/** Find the business component owning an agent, including nested agent executions. */
export function ownerCallId(
  call: CallSummary,
  calls: readonly CallSummary[],
  byId?: ReadonlyMap<string, CallSummary>,
): string {
  let current = call;
  const seen = new Set<string>();
  while (
    isAgentCall(current) &&
    current.parentCallId &&
    !seen.has(current.callId)
  ) {
    seen.add(current.callId);
    const parent = byId
      ? byId.get(current.parentCallId)
      : calls.find((item) => item.callId === current.parentCallId);
    if (!parent) break;
    current = parent;
  }
  return current.callId;
}

export function isAgentCall(call: CallSummary | undefined): boolean {
  return call?.contractId === 'contract.agent';
}

export function callStages(
  measurements: MeasurementSummary[],
  harness: (ref: string) => HarnessStage | null,
): Map<string, HarnessStage> {
  const stages = new Map<string, HarnessStage>();
  const ambiguous = new Set<string>();
  for (const measurement of measurements) {
    const stage = harness(measurement.ref);
    if (!stage) continue;
    const prior = stages.get(measurement.callId);
    if (
      prior &&
      (prior.session !== stage.session || prior.variant !== stage.variant)
    )
      ambiguous.add(measurement.callId);
    stages.set(measurement.callId, stage);
  }
  for (const id of ambiguous) stages.delete(id);
  return stages;
}
