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

import type { JsonObject } from '../../contracts/index.js';
import { trainingFindingFields } from '../../contracts/plugin-types/proposer.js';
import { trainingView } from './training-analysis.js';
import type { EvidenceCall } from '../../contracts/models/summary-evidence.js';
import { digest, object, string, strings } from '../../shared/json.js';
import { optionalFact } from '../../shared/optional-fact.js';
import { attemptKey } from '../storage/history.js';
import type { EvidenceOptions } from './evidence.js';

export interface TrainingReceipts {
  // A projected observation never replaces the original in the dependency graph.
  projected: Map<EvidenceCall, EvidenceCall>;
  links: Map<EvidenceCall, JsonObject>;
  tasks: Map<string, string[]>;
  bindings: Map<string, string>;
  findings: Map<
    EvidenceCall,
    { inputs: string[]; reads: string[]; fields: JsonObject }
  >;
}

/** Join already visible training evaluations to completed proposals. Never
 * authorize a raw call, descendant, result artifact or workspace through a join. */
export async function trainingReceipts(
  options: EvidenceOptions,
  calls: EvidenceCall[],
  allowed: Set<EvidenceCall>,
  training: Set<string>,
  observed: (call: EvidenceCall, generated?: boolean) => boolean,
): Promise<TrainingReceipts> {
  const projected = new Map<EvidenceCall, EvidenceCall>();
  const links = new Map<EvidenceCall, JsonObject>();
  const tasks = new Map<string, string[]>();
  const bindings = new Map<string, string>();
  const findings: TrainingReceipts['findings'] = new Map();
  const result = { projected, links, tasks, bindings, findings };
  if (
    options.kind !== 'reflection' ||
    options.view === 'execution' ||
    !training.size
  )
    return result;
  const evaluations = new Map<string, EvidenceCall>();
  const bySource = new Map<string, EvidenceCall[]>();
  const byId = new Map<string, EvidenceCall>();
  for (const call of calls) {
    const { record, input, output } = call;
    if (call.parent !== 'root') continue;
    const id = string(record.callId);
    byId.set(id, call);
    if (
      !training.has(id) ||
      !allowed.has(call) ||
      !observed(call) ||
      record.status !== 'succeeded' ||
      typeof input.candidateRef !== 'string' ||
      typeof output.measurementRef !== 'string'
    )
      continue;
    const ref = output.measurementRef;
    options.context.signal?.throwIfAborted();
    const measurement = await optionalFact(
      options.context.facts,
      'measurements',
      ref,
    );
    if (
      !measurement ||
      measurement.experimentId !== options.context.experimentId ||
      measurement.callId !== id ||
      measurement.ref !== ref ||
      measurement.candidateRef !== input.candidateRef ||
      measurement.status !== 'succeeded'
    )
      continue;
    evaluations.set(ref, call);
    tasks.set(ref, strings(input.taskIds));
    if (
      typeof record.bindingConfigDigest === 'string' &&
      typeof record.pluginId === 'string'
    ) {
      bindings.set(
        ref,
        digest({
          bindingId: record.bindingId!,
          plugin: record.pluginId,
          config: record.bindingConfigDigest,
          evaluator: measurement.evaluator ?? null,
          implementation: record.pluginArtifactDigest ?? null,
          protocol: record.protocolDigest ?? null,
          revision: record.revisionRef ?? null,
        }),
      );
    }
    for (const path of new Set(strings(record.policySources ?? []))) {
      const results = bySource.get(path) ?? [];
      results.push(call);
      bySource.set(path, results);
    }
  }
  if (!evaluations.size) return result;

  function receipt(
    call: EvidenceCall,
    refs: string[],
    input: JsonObject,
    output: JsonObject,
  ): EvidenceCall {
    if (allowed.has(call) && observed(call)) return call;
    const cached = projected.get(call);
    if (cached) return cached;
    const { bindingId, path, revisionRef, status, finishedAt } = call.record;
    // Raw call IDs hash the complete input, which may include private selection state.
    const callId =
      'observation-' + digest({ bindingId, path, refs }).slice(0, 32);
    const safe = {
      record: {
        callId,
        bindingId: string(bindingId),
        revisionRef: revisionRef ?? null,
        status: string(status),
        finishedAt: string(finishedAt),
        parentCallId: 'root',
        path: string(path),
        input,
        output,
      },
      parent: call.parent,
      frame: call.frame,
      input,
      output,
    };
    projected.set(call, safe);
    return safe;
  }
  let pluginReads: JsonObject[] | undefined;
  for (const call of byId.values()) {
    const { record, input, output } = call;
    if (
      record.contractId !== 'contract.proposer' ||
      !observed(call) ||
      typeof input.parent !== 'string' ||
      !Array.isArray(input.evidenceRefs) ||
      !input.evidenceRefs.length ||
      typeof record.path !== 'string'
    )
      continue;
    const refs = strings(input.evidenceRefs);
    if (
      !refs.every((ref) => {
        const parent = evaluations.get(ref);
        return (
          parent &&
          parent.input.candidateRef === input.parent &&
          Date.parse(string(parent.record.finishedAt)) <=
            Date.parse(string(record.startedAt ?? record.finishedAt))
        );
      })
    )
      continue;

    const trainingResults = (bySource.get(record.path) ?? [])
      .filter(
        (evaluation) =>
          record.status === 'succeeded' &&
          evaluation.input.candidateRef === output.candidateRef &&
          Date.parse(
            string(evaluation.record.startedAt ?? evaluation.record.finishedAt),
          ) >= Date.parse(string(record.finishedAt)),
      )
      .map((evaluation) => string(evaluation.output.measurementRef));
    const proposal = receipt(
      call,
      refs,
      { parent: input.parent, evidenceRefs: refs },
      trainingResults.length
        ? { candidateRef: string(output.candidateRef) }
        : {},
    );
    const link: JsonObject = { trainingInputs: refs, trainingResults };
    if (
      record.status === 'succeeded' &&
      (output.status === 'created' ||
        output.status === 'no-change' ||
        output.status === 'batch')
    )
      link.decision = output.status;
    if (trainingResults.length && options.observe.includeCandidateDiffs)
      link.candidateChanges = 'context/evolution/comparisons.json';
    links.set(proposal, link);

    // This field is written only after the Manager has checked the exact output,
    // successful reads, revision, consumer and producer attempt at dispatch.
    if (
      record.status !== 'succeeded' ||
      typeof record.analysisSourceAttempt !== 'string'
    )
      continue;
    const analysis = object(object(input.observations).trainingAnalysis);
    const source = byId.get(string(analysis.sourceCallId));
    if (
      !source ||
      source.record.status !== 'succeeded' ||
      source.record.policyRevisionRef !== record.policyRevisionRef ||
      attemptKey(source.record) !== record.analysisSourceAttempt ||
      !observed(
        source,
        options.observe.includeGeneratedSources &&
          typeof source.record.pluginArtifactDigest === 'string',
      )
    )
      continue;
    const reads = strings(analysis.evidenceRefs);
    if (!reads.length || !reads.every((ref) => refs.includes(ref))) continue;
    const analyzer = receipt(source, reads, { evidenceRefs: reads }, {});
    link.analysisSource = analyzer.record.callId!;
    links.set(analyzer, {
      trainingReads: reads,
      deliveredTo: [
        ...strings(links.get(analyzer)?.deliveredTo ?? []),
        string(proposal.record.callId),
      ],
    });
    // A dispatch receipt confirms delivery. Release finding text separately,
    // only for a measurement-only analyzer whose entire read set is authorized.
    const inputs = Object.values(source.input).filter(
      (value) => value !== null,
    );
    if (
      !source.record.pluginArtifactDigest ||
      !inputs.length ||
      !inputs.every(
        (value) => typeof value === 'string' && evaluations.has(value),
      ) ||
      digest(source.output.trainingAnalysis ?? null) !== digest(analysis)
    )
      continue;
    pluginReads ??= await options.context.facts.list('plugin-reads');
    const actual = new Set(
      pluginReads
        .filter(
          (row) =>
            row.experimentId === options.context.experimentId &&
            row.callId === source.record.callId &&
            row.attempt === record.analysisSourceAttempt &&
            trainingView(row.view),
        )
        .flatMap((row) => strings(row.refs)),
    );
    if (
      !reads.every((ref) => actual.has(ref)) ||
      ![...actual].every((ref) => inputs.includes(ref))
    )
      continue;
    const fields: JsonObject = {};
    for (const key of trainingFindingFields)
      if (analysis[key] !== undefined) fields[key] = strings(analysis[key]);
    findings.set(analyzer, {
      inputs: strings(inputs),
      reads: [...actual],
      fields,
    });
  }
  return result;
}
