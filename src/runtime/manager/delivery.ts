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

import type { JsonValue, RuntimeContext } from '../../contracts/index.js';
import type { RecipeDeclaration } from '../../contracts/recipe.js';
import { object, string } from '../../shared/json.js';
import { pointerValue } from '../evolution/resources.js';

/** Check an actual successful measurement and its producing call independently of the Policy graph. */
export async function verifyFinalMeasurement(
  delivery: NonNullable<RecipeDeclaration['delivery']>,
  output: JsonValue,
  context: RuntimeContext,
): Promise<void> {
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
      call.callId === measurement.callId
    )
      return;
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
      throw error;
  }
  throw new Error(
    'Required final measurement must be complete, successful and belong to the delivered candidate',
  );
}
