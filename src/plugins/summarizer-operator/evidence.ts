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
  metricSelectorContract,
  operatorProposerContract,
  operatorSummarizerContract,
  operatorbenchContract,
  type JsonObject,
  type JsonValue,
} from '../../contracts/index.js';
import type {
  EvidenceCall,
  SummaryEvidence,
} from '../../contracts/models/summary-evidence.js';
import { canonical, digest } from '../../shared/json.js';

function matches(record: JsonObject): boolean {
  const input = record.input;
  return (
    record.contractId === operatorSummarizerContract.id &&
    input !== null &&
    typeof input === 'object' &&
    !Array.isArray(input) &&
    input.phase === 'metrics'
  );
}

/** A selected summary can repeat results from other producers. Require their scoped receipts too. */
function sourcesAllowed(
  authorized: readonly EvidenceCall[],
): (call: EvidenceCall) => boolean {
  const measurements = new Set<JsonValue | undefined>();
  const decisions = new Set<JsonValue | undefined>();
  const actions = new Map<JsonValue | undefined, EvidenceCall[]>();
  for (const call of authorized) {
    if (call.record.status !== 'succeeded') continue;
    if (
      call.record.contractId === operatorbenchContract.id &&
      typeof call.output.measurementRef === 'string'
    )
      measurements.add(call.output.measurementRef);
    if (
      call.record.contractId === metricSelectorContract.id &&
      typeof call.output.decisionRef === 'string'
    )
      decisions.add(call.output.decisionRef);
    if (
      call.record.contractId === operatorProposerContract.id &&
      call.input.phase === 'metrics' &&
      typeof call.output.analysisRef === 'string'
    ) {
      const group = actions.get(call.output.analysisRef) ?? [];
      group.push(call);
      actions.set(call.output.analysisRef, group);
    }
  }
  return (call) => {
    const { input } = call;
    if (
      !Array.isArray(input.actions) ||
      !input.actions.length ||
      !Array.isArray(input.measurementRefs)
    )
      return false;
    const attempt = (actions.get(input.analysisRef) ?? []).filter(
      (receipt) =>
        receipt.parent === call.parent &&
        receipt.input.round === input.round &&
        Date.parse(String(receipt.record.finishedAt)) <=
          Date.parse(String(call.record.finishedAt)),
    );
    const [proposalAction, ...repairs] = input.actions;
    const proposal = attempt.find(
      (receipt) =>
        receipt.input.action === 'propose' &&
        receipt.input.parentCandidateRef === input.parentCandidateRef &&
        receipt.input.incumbentMeasurementRef ===
          input.incumbentMeasurementRef &&
        canonical(receipt.output) === canonical(proposalAction),
    );
    if (!proposal) return false;
    // Each repair can add new model text, even when it returns the previous candidate.
    const measurementRefs = input.measurementRefs;
    let failedCandidate = proposal.output.candidateRef;
    for (const [index, repair] of repairs.entries()) {
      const receipt = attempt.find(
        (item) =>
          item.input.action === 'repair' &&
          item.input.analysisRef === input.analysisRef &&
          item.input.failedCandidateRef === failedCandidate &&
          item.input.measurementRef === measurementRefs[index] &&
          item.input.repairIndex === index + 1 &&
          canonical(item.output) === canonical(repair),
      );
      if (!receipt) return false;
      failedCandidate = receipt.output.candidateRef;
    }
    return (
      measurements.has(proposal.input.diagnosticMeasurementRef) &&
      measurements.has(input.incumbentMeasurementRef) &&
      (input.candidateDiagnosticMeasurementRef === null ||
        measurements.has(input.candidateDiagnosticMeasurementRef)) &&
      measurementRefs.every((ref) => measurements.has(ref)) &&
      (input.decisionRef === null || decisions.has(input.decisionRef))
    );
  };
}

function matchesArtifact({ input }: EvidenceCall, value: JsonObject): boolean {
  return (
    value.schemaVersion === 'rsi.operator-metrics-summary/v1' &&
    (value.actionReportRef === undefined ||
      value.actionReportRef ===
        'artifact:' + digest({ actions: input.actions })) &&
    value.round === input.round &&
    value.analysisRef === input.analysisRef &&
    value.parentCandidateRef === input.parentCandidateRef &&
    value.incumbentMeasurementRef === input.incumbentMeasurementRef &&
    value.candidateDiagnosticMeasurementRef ===
      input.candidateDiagnosticMeasurementRef &&
    value.decisionRef === input.decisionRef &&
    Array.isArray(input.candidateRefs) &&
    Array.isArray(value.candidateRefs) &&
    canonical(value.candidateRefs) === canonical(input.candidateRefs) &&
    Array.isArray(input.measurementRefs) &&
    Array.isArray(value.measurementRefs) &&
    canonical(value.measurementRefs) === canonical(input.measurementRefs)
  );
}

export const operatorSummaryEvidence: SummaryEvidence = {
  matches,
  sourcesAllowed,
  matchesArtifact,
};
