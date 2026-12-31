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
  jsonArray,
  type JsonObject,
  type JsonValue,
  type PolicyContext,
} from 'arsi/policy';

export async function measure(
  ctx: PolicyContext,
  step: string,
  candidateRef: JsonValue,
  action: 'evaluate' | 'full-call' = 'evaluate',
): Promise<JsonObject> {
  const measured = await ctx.invoke(
    'evaluator',
    {
      action,
      candidateRef,
      caseIds: ctx.config.caseIds,
    },
    { step },
  );
  const expected = ctx.state.kernelFormat ?? ctx.application.config?.format;
  const observed = measured.format ?? expected;
  if (!observed)
    throw new Error(
      'Operator kernel format is missing from the Application and baseline evaluation.',
    );
  if (expected && observed !== expected)
    throw new Error(
      `Evaluator format conflicts with the expected ${expected} kernel format.`,
    );
  ctx.state.kernelFormat = observed;
  return measured;
}

export async function profile(
  ctx: PolicyContext,
  step: string,
  candidateRef: JsonValue,
  assessmentMeasurementRef: JsonValue,
): Promise<JsonObject> {
  const measured = await ctx.invoke(
    'evaluator',
    {
      action: 'profile',
      candidateRef,
      assessmentMeasurementRef,
      caseIds: ctx.config.caseIds,
    },
    { step },
  );
  jsonArray(ctx.state.diagnosticRefs).push(measured.measurementRef);
  return measured;
}

// A repair starts from the failed candidate. Selection always compares the
// repaired candidate with the incumbent that started the attempt.
export async function assess(
  ctx: PolicyContext,
  proposal: JsonObject,
  incumbentMeasurementRef: JsonValue,
  repairContext: JsonObject,
): Promise<{
  actions: JsonObject[];
  candidateRef: JsonValue;
  measurementRef: JsonValue;
  ratio: number | null;
  latency: boolean;
  accepted: boolean;
  summary: JsonObject;
}> {
  const prefix = repairContext.phase === 'metrics' ? 'metrics_' : '';
  const actions = [proposal];
  const candidateRefs = [proposal.candidateRef];
  const measurementRefs: JsonValue[] = [];
  let candidate = proposal;
  let choice: JsonObject | undefined;
  while (candidate.status === 'created') {
    const step = actions.length > 1 ? prefix + 'repair_' : prefix;
    const { measurementRef } = await measure(
      ctx,
      step + 'evaluate',
      candidate.candidateRef,
    );
    measurementRefs.push(measurementRef);
    choice = await ctx.invoke(
      'selector',
      {
        incumbentMeasurementRef,
        candidateMeasurementRef: measurementRef,
      },
      { step: step + 'select' },
    );
    if (
      choice.candidateFeasible ||
      actions.length > Number(ctx.config.repairLimit)
    )
      break;
    const repaired = await ctx.invoke(
      'proposer',
      {
        ...repairContext,
        action: 'repair',
        goal: ctx.config.goal,
        failedCandidateRef: candidate.candidateRef,
        measurementRef,
        analysisRef: proposal.analysisRef,
        repairIndex: actions.length,
      },
      { step: prefix + 'repair' },
    );
    actions.push(repaired);
    if (repaired.status !== 'created') break;
    candidate = repaired;
    candidateRefs.push(candidate.candidateRef);
  }
  const feasible = choice?.candidateFeasible === true;
  const accepted = choice?.accepted === true;
  const decisionRef = feasible ? (choice?.decisionRef ?? null) : null;
  const outcome =
    proposal.status === 'failed'
      ? 'proposal-failed'
      : !measurementRefs.length
        ? 'no-change'
        : !feasible
          ? 'verification-failed'
          : accepted
            ? 'adopted'
            : 'verified-no-gain';
  const incumbent = Number(choice?.incumbentValue);
  const value = Number(choice?.candidateValue);
  return {
    actions,
    candidateRef: candidate.candidateRef,
    measurementRef: measurementRefs.at(-1) ?? null,
    ratio: feasible && incumbent > 0 && value > 0 ? value / incumbent : null,
    latency: choice?.metric === 'latencyMeanMs',
    accepted,
    summary: { candidateRefs, measurementRefs, decisionRef, outcome },
  };
}
