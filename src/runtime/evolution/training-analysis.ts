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
  JsonObject,
  JsonValue,
  RuntimeContext,
} from '../../contracts/index.js';
import {
  maxTrainingAnalysisBytes,
  trainingAnalysisSchema,
} from '../../contracts/plugin-types/proposer.js';
import { digest, object, string, strings } from '../../shared/json.js';
import { validate } from '../../shared/schema.js';
import { forEachInvocation } from './plugin-bindings.js';

export function trainingView(view: JsonValue | undefined): boolean {
  return view === 'training-summary' || view === 'training';
}

export function checkAnalysisSize(analysis: JsonObject): void {
  if (Buffer.byteLength(JSON.stringify(analysis)) > maxTrainingAnalysisBytes)
    throw new Error(
      'trainingAnalysis exceeds ' + maxTrainingAnalysisBytes + ' bytes',
    );
}

function field(
  value: JsonValue | undefined,
  key: string,
): JsonValue | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value[key]
    : undefined;
}

// Whole-object step expressions are verified against the actual producer at dispatch.
function literals(body: JsonObject): Map<string, JsonObject> {
  const result = new Map<string, JsonObject>();
  forEachInvocation(body, (binding, step) => {
    const analysis = field(
      field(step.with, 'observations'),
      'trainingAnalysis',
    );
    if (analysis && typeof analysis === 'object' && !Array.isArray(analysis))
      result.set(digest([binding, analysis]), analysis);
  });
  return result;
}

/** Only the analysis procedure is reusable across experiments. Preserve step expressions. */
export function portableAnalysisBody(
  body: JsonObject,
  requirements: JsonObject,
  plugins: JsonObject,
): JsonObject {
  const copy = structuredClone(body);
  forEachInvocation(copy, (binding, step) => {
    const contract =
      field(field(plugins[binding], 'contract'), 'id') ??
      field(requirements[binding], 'contract');
    if (contract !== 'contract.proposer') return;
    const observations = field(step.with, 'observations');
    if (
      !observations ||
      typeof observations !== 'object' ||
      Array.isArray(observations)
    )
      return;
    if (typeof observations.trainingAnalysis === 'object')
      delete observations.trainingAnalysis;
  });
  return copy;
}

async function visibleMeasurements(
  ctx: RuntimeContext,
  ref: string,
): Promise<Set<JsonValue | undefined>> {
  const view = await ctx.facts.read('evidence-views', ref);
  if (
    view.experimentId !== ctx.experimentId ||
    view.moduleKind !== 'reflection' ||
    view.view !== 'evolution-observations/v1' ||
    !trainingView(view.evidenceView) ||
    ref !== 'evidence-' + digest(view)
  )
    return new Set();
  const summary = object(view.files)['context/evolution/training-summary.json'];
  if (typeof summary !== 'string') return new Set();
  const rows = object(JSON.parse(summary)).measurements;
  return new Set(
    Array.isArray(rows) ? rows.map((m) => object(m).measurementRef) : [],
  );
}

/** Reject unsupported new literals while the Agent can still correct its draft. */
export async function validateLiteralAnalyses(
  ctx: RuntimeContext,
  body: JsonObject,
  previous: JsonObject,
  ref: string | null,
): Promise<void> {
  const pending = literals(body);
  if (!pending.size) return;
  for (const key of literals(previous).keys()) pending.delete(key);
  if (!pending.size) return;
  const visible = ref ? await visibleMeasurements(ctx, ref) : new Set();
  for (const analysis of pending.values()) {
    checkAnalysisSize(analysis);
    validate(trainingAnalysisSchema, analysis, 'trainingAnalysis');
    if (
      analysis.sourceCallId ||
      !strings(analysis.evidenceRefs).every((item) => visible.has(item))
    )
      throw new Error(
        'A literal trainingAnalysis requires references from the current Reflection training summary',
      );
  }
}

export async function fromReflection(
  ctx: RuntimeContext,
  revisionRef: string,
  analysis: JsonObject,
): Promise<boolean> {
  const revision = await ctx.facts.read('revisions', revisionRef);
  if (
    revision.experimentId !== ctx.experimentId ||
    revision.ref !== revisionRef ||
    !revision.evidenceViewRef ||
    !literals(object(object(revision.strategy).body)).has(
      digest([ctx.bindingId, analysis]),
    )
  )
    return false;
  const visible = await visibleMeasurements(
    ctx,
    string(revision.evidenceViewRef),
  );
  return strings(analysis.evidenceRefs).every((ref) => visible.has(ref));
}
