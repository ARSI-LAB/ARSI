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
  Binding,
  EvaluationProtocol,
  JsonObject,
  JsonValue,
  RuntimeContext,
} from '../../contracts/index.js';
import { digest, object, string, strings } from '../../shared/json.js';
import {
  checkAnalysisSize,
  fromReflection,
  trainingView,
} from '../evolution/training-analysis.js';
import { attemptKey } from '../storage/history.js';
import { assertTraining, requireService } from './capabilities.js';

export type TrainingScope = {
  protocol?: EvaluationProtocol;
  training: readonly string[];
};

function groups(input: JsonObject): JsonObject[] {
  return [
    object(input.subject),
    ...Object.values(object(input.comparisons ?? {})).map((v) => object(v)),
  ];
}

/** Check every split before exposing any run. Record only successful evidence reads. */
export async function verifierContext(
  ctx: RuntimeContext,
  scope: TrainingScope,
  input: JsonObject,
): Promise<RuntimeContext> {
  const allowed = new Set<string>();
  for (const group of groups(input)) {
    for (const ref of strings(group.measurementRefs)) {
      const m = await assertTraining(ctx, ref, scope.protocol, scope.training);
      if (m.status !== 'succeeded' || m.candidateRef !== group.candidateRef)
        throw new Error(
          'Verifier requires successful training measurements of the declared candidate',
        );
      allowed.add(ref);
    }
  }
  return ctx.extend({
    async readEvidence(this: RuntimeContext, refs, options) {
      if (
        !refs.length ||
        !refs.every((ref) => allowed.has(ref)) ||
        options?.view !== 'training'
      )
        throw new Error('Denied evidence outside verifier inputs');
      const projected = await ctx.readEvidence.call(this, refs, options);
      const receipt = {
        experimentId: ctx.experimentId,
        callId: ctx.callId,
        attempt: ctx.idempotencyKey,
        refs,
        view: options.view,
      };
      await ctx.facts.write('plugin-reads', digest(receipt), receipt);
      return projected;
    },
  });
}

/** Filter expired literal observations from the private input copy before deriving its call ID. */
export function currentAnalysis(input: JsonObject): JsonObject | undefined {
  if (input.observations === undefined) return;
  const observations = object(input.observations);
  if (observations.trainingAnalysis === undefined) return;
  const analysis = object(observations.trainingAnalysis);
  checkAnalysisSize(analysis);
  const refs = strings(analysis.evidenceRefs);
  const available = new Set(strings(input.evidenceRefs));
  if (!analysis.sourceCallId && refs.every((ref) => !available.has(ref))) {
    delete observations.trainingAnalysis;
    return;
  }
  if (!refs.every((ref) => available.has(ref)))
    throw new Error('trainingAnalysis requires current proposal evidence');
  return analysis;
}

async function fromAnalyzer(
  ctx: RuntimeContext,
  source: JsonObject,
  verifier: boolean,
  parent: JsonValue,
  analysis: JsonObject,
  revisionRef: string | null | undefined,
  sources: readonly string[],
  protocol?: EvaluationProtocol,
): Promise<boolean> {
  const id = string(analysis.sourceCallId);
  if (verifier) {
    const declared = groups(object(source.input));
    const refs = new Set(declared.flatMap((g) => strings(g.measurementRefs)));
    const cited = strings(analysis.evidenceRefs);
    if (
      declared[0].candidateRef !== parent ||
      refs.size !== cited.length ||
      !cited.every((ref) => refs.has(ref))
    )
      return false;
  }
  if (
    source.callId !== id ||
    source.experimentId !== ctx.experimentId ||
    source.status !== 'succeeded' ||
    source.parentCallId !== 'root' ||
    source.policyRevisionRef !== revisionRef ||
    (!verifier && !source.pluginArtifactDigest) ||
    !sources.includes(string(source.path)) ||
    (protocol && source.protocolDigest !== digest(protocol)) ||
    digest(object(source.output).trainingAnalysis ?? null) !== digest(analysis)
  )
    return false;
  const attempt = attemptKey(source);
  const reads = new Set<string>();
  for (const row of await ctx.facts.list('plugin-reads')) {
    if (
      row.experimentId === ctx.experimentId &&
      row.callId === id &&
      row.attempt === attempt &&
      trainingView(row.view)
    )
      for (const ref of strings(row.refs)) reads.add(ref);
  }
  return strings(analysis.evidenceRefs).every((ref) => reads.has(ref));
}

/** Analysis confers no authority. Verify producer, consumer and measurement ownership separately. */
export async function verifyTrainingAnalysis(
  ctx: RuntimeContext,
  scope: TrainingScope,
  binding: Binding,
  parent: JsonValue,
  analysis: JsonObject,
  revisionRef: string | null | undefined,
  sources: readonly string[],
): Promise<string | undefined> {
  const grant = requireService(ctx, 'readEvidence');
  if (
    (grant && !trainingView(grant.evidence)) ||
    (binding.plugin === 'proposer.agent' &&
      !trainingView(binding.config.evidenceView))
  )
    throw new Error('Denied trainingAnalysis evidence view');
  const sourceId = analysis.sourceCallId;
  const source = sourceId
    ? await ctx.facts.read('calls', string(sourceId))
    : undefined;
  const verifier =
    source?.contractId === 'contract.verifier' &&
    source.pluginId === 'verifier.harness';
  for (const ref of strings(analysis.evidenceRefs)) {
    const measurement = await assertTraining(
      ctx,
      ref,
      scope.protocol,
      scope.training,
    );
    if (
      measurement.status !== 'succeeded' ||
      (!verifier && measurement.candidateRef !== parent)
    )
      throw new Error(
        'trainingAnalysis requires successful measurements of the proposal parent',
      );
  }
  const proven = source
    ? await fromAnalyzer(
        ctx,
        source,
        verifier,
        parent,
        analysis,
        revisionRef,
        sources,
        scope.protocol,
      )
    : revisionRef && (await fromReflection(ctx, revisionRef, analysis));
  if (!proven) throw new Error('Denied unverified trainingAnalysis source');
  return source ? attemptKey(source) : undefined;
}
