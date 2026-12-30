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

export function searchDefaults(plugin: string): JsonObject {
  return {
    memory: false,
    reflection: false,
    bindings: {
      proposer: { plugin },
      selector: {
        plugin: 'selector.metric',
        config: {
          metric: 'requestThroughput',
          direction: 'maximize',
          constraints: [{ metric: 'sloSatisfied', min: 1 }],
        },
      },
    },
  };
}

export function searchResultSchema(
  stopReasons: string[],
  extraFields: JsonObject = {},
): JsonObject {
  const properties = {
    status: { enum: ['selected', 'no-feasible-configuration'] },
    stopReason: { enum: stopReasons },
    baselineCandidateRef: { type: 'string', minLength: 1 },
    baselineMeasurementRef: { type: 'string', minLength: 1 },
    candidateRef: { type: ['string', 'null'] },
    measurementRef: { type: ['string', 'null'] },
    parameters: { type: ['object', 'null'], additionalProperties: true },
    measurementRefs: { type: 'array', items: { type: 'string' } },
    ...extraFields,
  };
  return {
    type: 'object',
    additionalProperties: false,
    properties,
    required: Object.keys(properties),
  };
}

// The baseline can be expensive. Save its reference independently of selection.
export async function baseline(ctx: PolicyContext): Promise<string> {
  const { state } = ctx;
  const candidateRef =
    ctx.input.candidateRef ?? ctx.application.initialCandidate;
  if (typeof candidateRef !== 'string' || !candidateRef)
    throw new Error('Expected an initial candidate reference');
  if (!state.baselineMeasurement) {
    const result = await ctx.invoke(
      'evaluator',
      { candidateRef },
      { step: 'baseline' },
    );
    state.baselineMeasurement = result.measurementRef;
    await ctx.checkpoint('baseline');
  }
  if (state.baselineFeasible === undefined) {
    const choice = await ctx.invoke(
      'selector',
      {
        incumbentMeasurementRef: state.baselineMeasurement,
        candidateMeasurementRef: state.baselineMeasurement,
      },
      { step: 'baseline_feasibility' },
    );
    state.baselineFeasible = choice.candidateFeasible;
    state.bestCandidate = choice.candidateFeasible ? candidateRef : null;
    state.bestMeasurement = choice.candidateFeasible
      ? state.baselineMeasurement
      : null;
    state.bestParameters = null;
    state.history = [];
  }
  return candidateRef;
}

export async function trial(
  ctx: PolicyContext,
  baselineCandidateRef: string,
  candidateRef: JsonValue,
  parameters: JsonValue,
): Promise<JsonObject> {
  const { state } = ctx;
  let measurementRef = state.baselineMeasurement;
  if (candidateRef !== baselineCandidateRef) {
    const measurement = await ctx.invoke(
      'evaluator',
      { candidateRef },
      { step: 'evaluate_candidate' },
    );
    measurementRef = measurement.measurementRef;
  }
  const selection = await ctx.invoke(
    'selector',
    {
      incumbentMeasurementRef:
        state.bestMeasurement ?? state.baselineMeasurement,
      candidateMeasurementRef: measurementRef,
    },
    { step: 'select' },
  );
  jsonArray(state.history).push(measurementRef);
  if (
    selection.candidateFeasible &&
    (state.bestMeasurement === null || selection.accepted)
  ) {
    state.bestCandidate = candidateRef;
    state.bestMeasurement = measurementRef;
    state.bestParameters = parameters;
  }
  return { measurementRef, decisionRef: selection.decisionRef };
}

export function result(
  ctx: PolicyContext,
  baselineCandidateRef: string,
  stopReason: JsonValue,
): JsonObject {
  const { state } = ctx;
  return {
    status:
      state.bestCandidate === null ? 'no-feasible-configuration' : 'selected',
    stopReason,
    baselineCandidateRef,
    baselineMeasurementRef: state.baselineMeasurement,
    candidateRef: state.bestCandidate,
    measurementRef: state.bestMeasurement,
    parameters: state.bestParameters,
    measurementRefs: state.history,
  };
}
