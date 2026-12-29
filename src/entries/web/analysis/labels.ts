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
  comparisonStages,
  type ComparisonPolicy,
} from './policy-presentation.js';
import type {
  CallSummary,
  CandidateSummary,
  MeasurementSummary,
  MetricRecord,
} from '../../../contracts/observation.js';
import {
  sessionLabel,
  evaluationPathLabel,
  evaluationGroup,
  type HarnessStage,
} from '../../../shared/observation/session-label-model.js';
import { evaluationOrdinals } from '../../../shared/observation/record-identifiers.js';

export function taskLabels(
  records: MetricRecord[],
): Map<string, string | null> {
  const tasks = new Map<string, string | null>();
  for (const { ref, item } of records) {
    if (item?.subjectKind !== 'task') continue;
    const prior = tasks.get(ref);
    tasks.set(
      ref,
      prior === undefined || prior === item.subjectId ? item.subjectId : null,
    );
  }
  return tasks;
}
export function buildSessionLabels(
  candidates: CandidateSummary[],
  calls: CallSummary[],
  measurements: MeasurementSummary[],
  records: MetricRecord[] = [],
  policy: ComparisonPolicy | null = null,
): {
  candidate(ref: string): string;
  evaluation(ref: string): string;
  stage(ref: string, policyRef?: string | null): string;
  harness(ref: string): HarnessStage | null;
  task(ref: string): string | null;
  evaluationGroup(refs: string[]): string | null;
  isHarness: boolean;
  candidateStage(ref: string): HarnessStage | null;
} {
  const comparison = comparisonStages(
    policy,
    candidates,
    calls,
    measurements,
    records,
  );
  const sessions = new Map(
    calls
      .filter((call) => call.path)
      .map((call) => [call.path, call.sessionId]),
  );
  const names = new Map<string, string>();
  const fallback = new Map(
    [...candidates]
      .sort((a, b) => a.ref.localeCompare(b.ref))
      .map((c, index) => [c.ref, `Candidate ${index + 1}`]),
  );
  const groups = new Map<string, CandidateSummary[]>();
  for (const candidate of candidates) {
    const origin = comparison?.candidates.get(candidate.ref);
    const name =
      candidate.parentRef === null
        ? 'Baseline'
        : origin
          ? `${origin.session} · ${origin.variant}`
          : sessionLabel(sessions.get(candidate.originPath ?? null));
    if (name && !origin && candidate.batchPosition !== undefined) {
      names.set(
        candidate.ref,
        `${name} · Candidate ${candidate.batchPosition}`,
      );
      continue;
    }
    if (name) groups.set(name, [...(groups.get(name) ?? []), candidate]);
  }
  for (const [name, group] of groups)
    for (const [index, candidate] of group
      .sort((a, b) => a.ref.localeCompare(b.ref))
      .entries())
      names.set(
        candidate.ref,
        `${name}${group.length > 1 ? ` · ${index + 1}` : ''}`,
      );
  const byId = new Map(calls.map((call) => [call.callId, call]));
  const ordinals = evaluationOrdinals(measurements);
  const evaluations = new Map<string, string>();
  const harness = new Map<string, HarnessStage>();
  const phases = new Map<string, string>();
  for (const measurement of measurements) {
    let call = byId.get(measurement.callId);
    const seen = new Set<string>();
    while (call && !seen.has(call.callId)) {
      seen.add(call.callId);
      const path = call.stepPath?.join('/') ?? call.path ?? '';
      const phase = comparison?.evaluations.get(measurement.ref);
      if (phase) {
        harness.set(measurement.ref, phase);
        evaluations.set(measurement.ref, `${phase.session} · ${phase.variant}`);
        break;
      }
      const label = evaluationPathLabel(path, call.sessionId);
      if (label) {
        evaluations.set(measurement.ref, label);
        const phase = path
          .split('/')
          .find((part) =>
            ['baseline', 'train', 'validate', 'test', 'final_test'].includes(
              part,
            ),
          );
        if (phase) phases.set(measurement.ref, phase);
        break;
      }
      call = call.parentCallId ? byId.get(call.parentCallId) : undefined;
    }
  }
  const duplicates = new Map<string, number>();
  for (const label of evaluations.values())
    duplicates.set(label, (duplicates.get(label) ?? 0) + 1);
  const tasks = taskLabels(records);
  const task = (ref: string) => tasks.get(ref) ?? null;
  const repeated = new Map<string, string[]>();
  for (const measurement of [...measurements].sort(
    (a, b) =>
      (a.startedAt ?? '').localeCompare(b.startedAt ?? '') ||
      a.ref.localeCompare(b.ref),
  )) {
    const label = evaluations.get(measurement.ref);
    if (label && harness.has(measurement.ref))
      repeated.set(label, [...(repeated.get(label) ?? []), measurement.ref]);
  }
  return {
    isHarness: comparison !== null,
    candidateStage: (ref) => comparison?.candidates.get(ref) ?? null,
    harness: (ref) => harness.get(ref) ?? null,
    task,
    evaluationGroup: (refs) =>
      evaluationGroup(refs, (ref) => harness.get(ref) ?? null, task),
    candidate: (ref) => names.get(ref) ?? fallback.get(ref) ?? 'Candidate',
    stage: (ref, policyRef) => {
      const variant = harness.get(ref)?.variant;
      if (variant) return variant;
      const phase = phases.get(ref);
      if (
        phase === 'validate' ||
        (phase === 'baseline' &&
          (policyRef === 'policy.wikiskill' || policyRef === 'policy.gym-rsi'))
      )
        return 'Validation set';
      if (phase === 'train') return 'Optimization set';
      if (phase === 'test' || phase === 'final_test') return 'Final test';
      return 'Other';
    },
    evaluation: (ref) => {
      const label = evaluations.get(ref);
      if (label && harness.has(ref)) {
        const refs = repeated.get(label) ?? [];
        return label + (refs.length > 1 ? ` · ${refs.indexOf(ref) + 1}` : '');
      }
      return label
        ? label +
            ((duplicates.get(label) ?? 0) > 1
              ? ` · Evaluation ${ordinals.get(ref)}`
              : '')
        : `Evaluation ${ordinals.get(ref) ?? ref}`;
    },
  };
}
