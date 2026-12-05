import type {
  JsonObject,
  JsonValue,
  RuntimeContext,
} from '../../contracts/index.js';
import { canonical, digest } from '../../shared/json.js';
import { redactJsonSecrets, secretValues } from '../../shared/secrets.js';
import type { EvidenceCall } from './evidence-window.js';

export function isOperatorMetricsSummary(record: JsonObject): boolean {
  const input = record.input;
  return (
    record.contractId === 'contract.summarizer-operator' &&
    input !== null &&
    typeof input === 'object' &&
    !Array.isArray(input) &&
    input.phase === 'metrics'
  );
}

/** A selected summary can repeat results from other producers. Require their scoped receipts too. */
export function operatorSummarySources(
  authorized: EvidenceCall[],
): (call: EvidenceCall) => boolean {
  const measurements = new Set<JsonValue | undefined>();
  const decisions = new Set<JsonValue | undefined>();
  const actions = new Map<JsonValue | undefined, EvidenceCall[]>();
  for (const call of authorized) {
    if (call.record.status !== 'succeeded') continue;
    if (
      call.record.contractId === 'contract.operatorbench' &&
      typeof call.output.measurementRef === 'string'
    )
      measurements.add(call.output.measurementRef);
    if (
      call.record.contractId === 'contract.selector-metrics' &&
      typeof call.output.decisionRef === 'string'
    )
      decisions.add(call.output.decisionRef);
    if (
      call.record.contractId === 'contract.proposer-operator' &&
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

export async function readOperatorSummary(
  context: RuntimeContext,
  call: EvidenceCall,
): Promise<string | undefined> {
  const { input, output } = call;
  if (
    call.record.status !== 'succeeded' ||
    typeof output.summaryRef !== 'string' ||
    !output.summaryRef.startsWith('artifact:')
  )
    return;
  let value: JsonValue;
  try {
    value = await context.artifacts.readJson(output.summaryRef);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return;
    throw error;
  }
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    value.access === 'private' ||
    value.visibility === 'private' ||
    value.schemaVersion !== 'rsi.operator-metrics-summary/v1' ||
    value.experimentId !== context.experimentId ||
    (value.actionReportRef !== undefined &&
      value.actionReportRef !==
        'artifact:' + digest({ actions: input.actions })) ||
    value.round !== input.round ||
    value.analysisRef !== input.analysisRef ||
    value.parentCandidateRef !== input.parentCandidateRef ||
    value.incumbentMeasurementRef !== input.incumbentMeasurementRef ||
    value.candidateDiagnosticMeasurementRef !==
      input.candidateDiagnosticMeasurementRef ||
    value.decisionRef !== input.decisionRef ||
    !Array.isArray(input.candidateRefs) ||
    !Array.isArray(value.candidateRefs) ||
    canonical(value.candidateRefs) !== canonical(input.candidateRefs) ||
    !Array.isArray(value.measurementRefs) ||
    canonical(value.measurementRefs) !== canonical(input.measurementRefs)
  )
    return;
  return canonical(redactJsonSecrets(value, secretValues()));
}
