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
  recipeDelivery,
  type RecipeDeclaration,
} from '../../contracts/recipe.js';
import { object, string } from '../../shared/json.js';
import { attemptKey } from '../storage/history.js';
import { measurementReference } from './facts.js';
import { pointerValue } from '../evolution/resources.js';

async function verifiedMeasurement(
  context: RuntimeContext,
  candidateRef: string,
  measurementRef: string,
  label: string,
): Promise<JsonObject> {
  try {
    const candidate = await context.readCandidate(candidateRef);
    const measurement = await context.readMeasurement(measurementRef);
    const call = await context.facts.read('calls', string(measurement.callId));
    if (
      candidate.ref === candidateRef &&
      measurement.ref === measurementRef &&
      measurement.candidateRef === candidateRef &&
      measurement.status === 'succeeded' &&
      measurement.coverage === 'complete' &&
      call.experimentId === context.experimentId &&
      call.status === 'succeeded' &&
      call.callId === measurement.callId &&
      measurementReference(attemptKey(call), measurement) === measurementRef
    )
      return measurement;
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
      throw error;
  }
  throw new Error(label);
}

type Delivery = NonNullable<RecipeDeclaration['delivery']>;

/** Resolve the declared JSON pointers in either a scripted case or a completed run. */
export function deliveryReferences(
  delivery: Delivery,
  output: JsonValue,
): {
  candidateRef: string;
  measurementRef: string;
  baselineMeasurementRef?: string;
} {
  let candidateRef: string, measurementRef: string;
  try {
    const value = object(output);
    candidateRef = string(pointerValue(value, delivery.candidateRef));
    measurementRef = string(pointerValue(value, delivery.measurementRef));
  } catch {
    throw new Error(
      'Required final measurement is missing from the Policy output',
    );
  }
  if (!delivery.baselineMeasurementRef) return { candidateRef, measurementRef };
  let baselineRef: string;
  try {
    baselineRef = string(
      pointerValue(object(output), delivery.baselineMeasurementRef),
    );
  } catch {
    throw new Error(
      'Required baseline measurement is missing from the Policy output',
    );
  }
  return { candidateRef, measurementRef, baselineMeasurementRef: baselineRef };
}

// A verified declaration takes precedence over conventional search and preview fields.
export function verifiedDelivery(
  record: JsonObject,
): ReturnType<typeof deliveryReferences> | undefined {
  if (record.finalMeasurement !== 'verified') return;
  const delivery = recipeDelivery(record.recipe);
  if (delivery) return deliveryReferences(delivery, record.output);
}

/** Check committed facts independently of the Policy's decision. */
export async function verifyFinalMeasurement(
  delivery: Delivery,
  output: JsonValue,
  context: RuntimeContext,
): Promise<void> {
  const {
    candidateRef,
    measurementRef,
    baselineMeasurementRef: baselineRef,
  } = deliveryReferences(delivery, output);
  const winner = await verifiedMeasurement(
    context,
    candidateRef,
    measurementRef,
    'Required final measurement must be complete, successful and belong to the delivered candidate',
  );
  if (baselineRef === undefined) return;
  const initial = string(
    (await context.applicationMetadata()).initialCandidateRef,
  );
  const baseline = await verifiedMeasurement(
    context,
    initial,
    baselineRef,
    'Required baseline measurement must be complete, successful and belong to the initial candidate',
  );
  if (
    !baseline.comparisonKey ||
    baseline.comparisonKey !== winner.comparisonKey
  )
    throw new Error(
      'Required baseline measurement must have the same nonempty comparisonKey as the final measurement',
    );
}
