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
import type { RecipeDeclaration } from '../../contracts/recipe.js';
import { object, string } from '../../shared/json.js';
import { pointerValue } from '../evolution/resources.js';

async function publishedMeasurement(
  context: RuntimeContext,
  candidateRef: string,
  measurementRef: string,
): Promise<JsonObject | undefined> {
  try {
    const candidate = await context.readCandidate(candidateRef);
    const measurement = await context.readMeasurement(measurementRef);
    const call = await context.facts.read('calls', string(measurement.callId));
    if (
      candidate.ref === candidateRef &&
      call.experimentId === context.experimentId &&
      call.status === 'succeeded' &&
      call.callId === measurement.callId
    )
      return measurement;
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
      throw error;
  }
  return undefined;
}

const standardPair = {
  candidateRef: '/candidateRef',
  measurementRef: '/measurementRef',
  baselineMeasurementRef: '/baselineMeasurementRef',
};

interface DeliveryReferences {
  candidateRef: string;
  measurementRef: string;
  baselineMeasurementRef?: string;
}

export function deliveryReferences(
  delivery: RecipeDeclaration['delivery'],
  output: JsonValue,
  isTypescript: boolean,
): DeliveryReferences | undefined {
  // The two standard final pointers must not disable a top-level TS comparison.
  // Custom pointers and explicitly required baselines keep their own meaning.
  const paths = delivery ?? standardPair;
  if (
    isTypescript &&
    paths.candidateRef === standardPair.candidateRef &&
    paths.measurementRef === standardPair.measurementRef &&
    !delivery?.baselineMeasurementRef &&
    output &&
    typeof output === 'object' &&
    !Array.isArray(output) &&
    Object.keys(standardPair).every(
      (key) => typeof output[key] === 'string' && output[key],
    )
  )
    delivery = standardPair;
  if (!delivery) return;
  let label = 'final';
  try {
    const value = object(output);
    const candidateRef = string(pointerValue(value, delivery.candidateRef));
    const measurementRef = string(pointerValue(value, delivery.measurementRef));
    if (!delivery.baselineMeasurementRef)
      return { candidateRef, measurementRef };
    label = 'baseline';
    const baselineMeasurementRef = string(
      pointerValue(value, delivery.baselineMeasurementRef),
    );
    return { candidateRef, measurementRef, baselineMeasurementRef };
  } catch {
    throw new Error(
      'Required ' + label + ' measurement is missing from the Policy output',
    );
  }
}

export function checkDeliveryMeasurements(
  refs: DeliveryReferences,
  winner: JsonObject | undefined,
  baseline?: {
    initialCandidateRef: string;
    measurement: JsonObject | undefined;
  },
): void {
  function matches(
    measurement: JsonObject | undefined,
    ref: string,
    candidate: string,
  ): measurement is JsonObject {
    return (
      measurement?.ref === ref &&
      measurement.candidateRef === candidate &&
      measurement.status === 'succeeded' &&
      measurement.coverage === 'complete'
    );
  }
  if (!matches(winner, refs.measurementRef, refs.candidateRef))
    throw new Error(
      'Required final measurement must be complete, successful and belong to the delivered candidate',
    );
  if (!refs.baselineMeasurementRef) return;
  if (
    !baseline ||
    !matches(
      baseline.measurement,
      refs.baselineMeasurementRef,
      baseline.initialCandidateRef,
    )
  )
    throw new Error(
      'Required baseline measurement must be complete, successful and belong to the initial candidate',
    );
  if (
    !baseline.measurement.comparisonKey ||
    baseline.measurement.comparisonKey !== winner.comparisonKey
  )
    throw new Error(
      'Required baseline measurement must have the same nonempty comparisonKey as the final measurement',
    );
}

export async function verifyFinalMeasurement(
  delivery: RecipeDeclaration['delivery'],
  output: JsonValue,
  context: RuntimeContext,
  isTypescript: boolean,
): Promise<void> {
  const refs = deliveryReferences(delivery, output, isTypescript);
  if (!refs) return;
  const winner = await publishedMeasurement(
    context,
    refs.candidateRef,
    refs.measurementRef,
  );
  if (!refs.baselineMeasurementRef)
    return checkDeliveryMeasurements(refs, winner);
  const initialCandidateRef = string(
    (await context.applicationMetadata()).initialCandidateRef,
  );
  checkDeliveryMeasurements(refs, winner, {
    initialCandidateRef,
    measurement: await publishedMeasurement(
      context,
      initialCandidateRef,
      refs.baselineMeasurementRef,
    ),
  });
}
