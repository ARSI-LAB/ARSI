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
  CandidateSummary,
  MeasurementSummary,
  MetricRecord,
} from '../../../contracts/observation.js';
import {
  sessionLabel,
  type HarnessStage,
} from '../../../shared/observation/session-label-model.js';

const policies = new Set([
  'policy.harness2',
  'policy.harness2-reflection',
  'policy.swebench-harness2-reflection',
]);
export interface ComparisonPolicy {
  taskIds: string[];
}
export function comparisonFromRecipe(value: unknown): ComparisonPolicy | null {
  if (!value || typeof value !== 'object' || !('policy' in value)) return null;
  const policy = value.policy;
  if (!policy || typeof policy !== 'object' || !('config' in policy))
    return null;
  const id = 'id' in policy ? policy.id : 'ref' in policy ? policy.ref : null;
  if (typeof id !== 'string' || !policies.has(id)) return null;
  const config = policy.config;
  if (!config || typeof config !== 'object' || !('dataset' in config))
    return null;
  const dataset = config.dataset;
  if (!dataset || typeof dataset !== 'object' || !('taskIds' in dataset))
    return null;
  const ids = dataset.taskIds;
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    !ids.every((id): id is string => typeof id === 'string' && id.length > 0) ||
    new Set(ids).size !== ids.length
  )
    return null;
  return { taskIds: ids };
}

/** Pair each Harness² arm within the same attempt. Older receipts share an opaque path prefix. */
function scope(call: CallSummary): string | null {
  if (call.sessionAttemptId) {
    const arms: Record<string, string> = {
      execute_base: 'Base',
      execute_inv: 'Invariant',
      execute_dom: 'Domain',
      execute_composed: 'Composed',
    };
    const arm = roles[call.bindingId] ?? arms[call.stepPath?.at(-1) ?? ''];
    return arm ? JSON.stringify([call.sessionAttemptId, arm]) : null;
  }
  const end = call.path?.lastIndexOf('/') ?? -1;
  return end > 0
    ? JSON.stringify([call.parentCallId, call.path!.slice(0, end)])
    : null;
}
const roles: Record<string, HarnessStage['variant']> = {
  invariantProposer: 'Invariant',
  domainProposer: 'Domain',
  composer: 'Composed',
};
export function comparisonStages(
  policy: ComparisonPolicy | null,
  candidates: CandidateSummary[],
  calls: CallSummary[],
  measurements: MeasurementSummary[],
  records: MetricRecord[],
): {
  evaluations: Map<string, HarnessStage>;
  candidates: Map<string, HarnessStage>;
} | null {
  if (!policy || !measurements.length) return null;
  const byId = new Map(calls.map((call) => [call.callId, call]));
  const proposals = new Map<string, CallSummary[]>();
  for (const call of calls) {
    const key = scope(call);
    if (key && call.pluginId.startsWith('proposer.'))
      proposals.set(key, [...(proposals.get(key) ?? []), call]);
  }
  const tasks = new Map<string, Set<string>>();
  for (const record of records)
    if (record.item?.subjectKind === 'task') {
      const values = tasks.get(record.ref) ?? new Set<string>();
      values.add(record.item.subjectId);
      tasks.set(record.ref, values);
    }
  const evaluations = new Map<string, HarnessStage>();
  const byScope = new Map<string, HarnessStage>();
  for (const measurement of measurements) {
    let call = byId.get(measurement.callId);
    const seen = new Set<string>();
    while (call && call.bindingId !== 'evaluator' && !seen.has(call.callId)) {
      seen.add(call.callId);
      call = byId.get(call.parentCallId ?? '');
    }
    if (
      !call ||
      call.bindingId !== 'evaluator' ||
      !call.pluginId.startsWith('evaluator.')
    )
      return null;
    const key = scope(call),
      subjects = [...(tasks.get(measurement.ref) ?? [])];
    if (!key || subjects.length !== 1) return null;
    const index = policy.taskIds.indexOf(subjects[0]!);
    if (index < 0) return null;
    const sources = proposals.get(key) ?? [];
    if (
      (sources.length > 1 && !call.sessionAttemptId) ||
      (sources.length === 1 && !roles[sources[0]!.bindingId])
    )
      return null;
    const variant = sources.length ? roles[sources[0]!.bindingId]! : 'Base';
    if (
      variant === 'Base' &&
      !candidates.some(
        (c) => c.ref === measurement.candidateRef && c.parentRef === null,
      )
    )
      return null;
    const stage = {
      session: sessionLabel(call.sessionId) ?? `Task ${index + 1}`,
      variant,
    };
    const previous = byScope.get(key);
    if (
      previous &&
      (previous.session !== stage.session || previous.variant !== stage.variant)
    )
      return null;
    byScope.set(key, stage);
    evaluations.set(measurement.ref, stage);
  }
  const mappedCandidates = new Map<string, HarnessStage>();
  for (const candidate of candidates) {
    if (candidate.parentRef === null) continue;
    const origins = calls.filter(
      (call) =>
        call.path === candidate.originPath &&
        roles[call.bindingId] &&
        call.pluginId.startsWith('proposer.'),
    );
    if (origins.length !== 1) return null;
    const key = scope(origins[0]!);
    const stage = key ? byScope.get(key) : undefined;
    if (!stage || stage.variant !== roles[origins[0]!.bindingId]) return null;
    mappedCandidates.set(candidate.ref, stage);
  }
  return { evaluations, candidates: mappedCandidates };
}
