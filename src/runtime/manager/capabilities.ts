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
  EvaluationProtocol,
} from '../../contracts/index.js';
import { digest, object, string, strings } from '../../shared/json.js';
export async function assertTraining(
  ctx: RuntimeContext,
  ref: string,
  protocol: EvaluationProtocol | undefined,
  training?: readonly string[],
): Promise<JsonObject> {
  if (!ref.startsWith('measurement-'))
    throw new Error('Evidence requires a measurement reference');
  const measurement = await ctx.facts.read('measurements', ref);
  const call = await ctx.facts.read('calls', string(measurement.callId));
  if (
    measurement.experimentId !== ctx.experimentId ||
    measurement.ref !== ref ||
    (protocol && call.protocolDigest !== digest(protocol)) ||
    call.experimentId !== ctx.experimentId ||
    call.status !== 'succeeded' ||
    call.bindingId === '_official' ||
    object(call.output).measurementRef !== ref
  )
    throw new Error('Evidence source denied');
  const train = protocol?.splits.train ?? training;
  const ids = strings(object(call.input).taskIds ?? []);
  if (!train || !ids.length || !ids.every((id) => train.includes(id)))
    throw new Error('Denied evidence from a protected split');
  return measurement;
}
export function trainingTasks(dataset: JsonValue | undefined): string[] {
  if (
    !dataset ||
    typeof dataset !== 'object' ||
    Array.isArray(dataset) ||
    !Array.isArray(dataset.trainTaskIds)
  )
    return [];
  const held = new Set(
    [
      dataset.validationTaskIds,
      dataset.testTaskIds,
      dataset.holdoutTaskIds,
    ].flatMap((ids) => (Array.isArray(ids) ? ids : [])),
  );
  return strings(dataset.trainTaskIds).filter((id) => !held.has(id));
}
